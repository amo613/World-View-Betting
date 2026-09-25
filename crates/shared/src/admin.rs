//! Admin set safety (spec 0015). is_admin is a flat off-chain flag (users.is_admin,
//! seeded from SOLANA_ADMIN_PUBKEY); an admin may promote others. The last-admin
//! guard makes it impossible to remove the final admin, so control of the platform
//! can never be lost. Pure and unit tested.

pub fn is_admin(admins: &[String], wallet: &str) -> bool {
    admins.iter().any(|a| a == wallet)
}

/// Only an admin may promote another wallet to admin.
pub fn can_promote(actor_is_admin: bool) -> bool {
    actor_is_admin
}

/// An admin may be removed only if they are an admin and are not the last one.
pub fn can_remove_admin(admins: &[String], target: &str) -> bool {
    is_admin(admins, target) && admins.len() > 1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn membership_and_promotion() {
        let admins = vec!["me".to_string(), "you".to_string()];
        assert!(is_admin(&admins, "me"));
        assert!(!is_admin(&admins, "stranger"));
        assert!(can_promote(true));
        assert!(!can_promote(false));
    }

    #[test]
    fn cannot_remove_the_last_admin() {
        let two = vec!["me".to_string(), "you".to_string()];
        assert!(can_remove_admin(&two, "you"));
        let one = vec!["me".to_string()];
        assert!(!can_remove_admin(&one, "me")); // last admin protected
        assert!(!can_remove_admin(&two, "stranger")); // not an admin
    }
}
