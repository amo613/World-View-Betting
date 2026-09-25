//! Fetching evidence pages (spec 0017 evidence child, "Fetch and extraction"): a
//! browser like agent, a 10 second timeout, at most 5 redirects and 5 MB. The SSRF
//! guard resolves every host itself, refuses private, loopback, link local and other
//! non public addresses, and pins the connection to the address it checked, on every
//! redirect hop, so a DNS answer cannot change between the check and the request.
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use url::Url;

const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0 Safari/537.36";
pub const MAX_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_REDIRECTS: usize = 5;
pub const TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum FetchError {
    #[error("only http and https links are fetched")]
    Scheme,
    #[error("{0} is not a public address")]
    NotPublic(String),
    #[error("the host {0} does not resolve")]
    Unresolved(String),
    #[error("more than {MAX_REDIRECTS} redirects")]
    Redirects,
    #[error("the page is larger than 5 MB")]
    TooLarge,
    #[error("{0}")]
    Http(String),
}

fn v4_public(a: Ipv4Addr) -> bool {
    let [o0, o1, o2, _] = a.octets();
    !(a.is_private()
        || a.is_loopback()
        || a.is_link_local()
        || a.is_unspecified()
        || a.is_broadcast()
        || a.is_documentation()
        || a.is_multicast()
        || o0 == 0
        || (o0 == 100 && (64..=127).contains(&o1)) // shared address space (carrier NAT)
        || (o0 == 192 && o1 == 0 && o2 == 0) // IETF protocol assignments
        || (o0 == 198 && (o1 == 18 || o1 == 19)) // benchmarking
        || o0 >= 240) // reserved
}

fn v6_public(a: Ipv6Addr) -> bool {
    if let Some(v4) = a.to_ipv4_mapped() {
        return v4_public(v4);
    }
    let s = a.segments();
    !(a.is_loopback()
        || a.is_unspecified()
        || a.is_multicast()
        || (s[0] & 0xfe00) == 0xfc00 // unique local
        || (s[0] & 0xffc0) == 0xfe80 // link local
        || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
        || (s[0] == 0x0064 && s[1] == 0xff9b)) // NAT64 onto IPv4, possibly private
}

/// Whether an address may be fetched (the SSRF guard).
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => v4_public(a),
        IpAddr::V6(a) => v6_public(a),
    }
}

/// A link a user or the search handed us: http or https, a host, no credentials.
pub fn parse_link(link: &str) -> Result<Url, FetchError> {
    let u = Url::parse(link.trim()).map_err(|_| FetchError::Scheme)?;
    if !matches!(u.scheme(), "http" | "https")
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err(FetchError::Scheme);
    }
    Ok(u)
}

/// Resolve the URL's host to a public address (an IP literal is checked as is).
async fn public_address(u: &Url) -> Result<SocketAddr, FetchError> {
    let host = u.host_str().ok_or(FetchError::Scheme)?.to_string();
    let port = u.port_or_known_default().unwrap_or(443);
    let addrs: Vec<SocketAddr> =
        tokio::net::lookup_host((host.trim_matches(|c| c == '[' || c == ']'), port))
            .await
            .map_err(|_| FetchError::Unresolved(host.clone()))?
            .collect();
    if addrs.is_empty() {
        return Err(FetchError::Unresolved(host));
    }
    // Every answer must be public: a mixed answer is a rebinding attempt.
    if let Some(bad) = addrs.iter().find(|a| !is_public(a.ip())) {
        return Err(FetchError::NotPublic(bad.ip().to_string()));
    }
    Ok(addrs[0])
}

/// A fetched page: where it ended up, its status and its text (lossy UTF-8).
#[derive(Debug, Clone)]
pub struct Page {
    pub url: Url,
    pub status: u16,
    pub content_type: String,
    pub body: String,
}

/// Fetch `link` under the guard, following at most 5 redirects, each checked again.
pub async fn fetch(link: &str) -> Result<Page, FetchError> {
    let mut url = parse_link(link)?;
    for _ in 0..=MAX_REDIRECTS {
        let addr = public_address(&url).await?;
        let host = url.host_str().unwrap_or_default().to_string();
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .resolve(&host, addr)
            .build()
            .map_err(|e| FetchError::Http(e.to_string()))?;
        let mut resp = client
            .get(url.clone())
            .header("accept-language", "en-US,en;q=0.9")
            .send()
            .await
            .map_err(|e| FetchError::Http(e.without_url().to_string()))?;
        let status = resp.status();
        if status.is_redirection() {
            let next = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| FetchError::Http(format!("{status} without a location")))?;
            url = parse_link(url.join(next).map_err(|_| FetchError::Scheme)?.as_str())?;
            continue;
        }
        if resp
            .content_length()
            .is_some_and(|n| n as usize > MAX_BYTES)
        {
            return Err(FetchError::TooLarge);
        }
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string();
        let mut bytes = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| FetchError::Http(e.without_url().to_string()))?
        {
            if bytes.len() + chunk.len() > MAX_BYTES {
                return Err(FetchError::TooLarge);
            }
            bytes.extend_from_slice(&chunk);
        }
        return Ok(Page {
            url,
            status: status.as_u16(),
            content_type,
            body: String::from_utf8_lossy(&bytes).into_owned(),
        });
    }
    Err(FetchError::Redirects)
}

/// The registrable domain of a host ("www.bbc.co.uk" gives "bbc.co.uk"), by the
/// public suffix list; the hint corroboration rule compares these (AC-21).
pub fn registrable_domain(host: &str) -> Option<String> {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    psl::domain_str(&h).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_guard_refuses_every_non_public_address() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "0.0.0.0",
            "100.64.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "198.18.0.1",
            "240.0.0.1",
            "::1",
            "::",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "2001:db8::1",
            "64:ff9b::a00:1",
        ] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "8.8.8.8",
            "104.18.36.169",
            "2606:4700:440d::6812:24a9",
            "::ffff:8.8.8.8",
        ] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn only_plain_http_and_https_links_pass() {
        assert!(parse_link("https://example.com/a").is_ok());
        assert!(parse_link("http://example.com").is_ok());
        for bad in [
            "ftp://example.com",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://user:pw@example.com",
            "not a url",
        ] {
            assert_eq!(parse_link(bad).err(), Some(FetchError::Scheme), "{bad}");
        }
    }

    #[tokio::test]
    async fn a_host_resolving_to_loopback_is_refused_before_any_request() {
        assert!(matches!(
            fetch("http://localhost:8080/admin").await,
            Err(FetchError::NotPublic(_))
        ));
        assert!(matches!(
            fetch("http://127.0.0.1/").await,
            Err(FetchError::NotPublic(_))
        ));
        assert!(matches!(
            fetch("http://[::1]/").await,
            Err(FetchError::NotPublic(_))
        ));
        assert!(matches!(
            fetch("http://169.254.169.254/latest/meta-data").await,
            Err(FetchError::NotPublic(_))
        ));
    }

    #[test]
    fn registrable_domains_follow_the_public_suffix_list() {
        assert_eq!(
            registrable_domain("www.bbc.co.uk").as_deref(),
            Some("bbc.co.uk")
        );
        assert_eq!(
            registrable_domain("rollcall.com").as_deref(),
            Some("rollcall.com")
        );
        assert_eq!(
            registrable_domain("news.example.com.").as_deref(),
            Some("example.com")
        );
        assert_eq!(
            registrable_domain("user.github.io").as_deref(),
            Some("user.github.io")
        );
    }
}
