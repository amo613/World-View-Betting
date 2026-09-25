//! One gate for every adsb.lol call this engine makes: the flights map layer (the
//! military sweep and the civil hub round robin) and the `adsb` oracle adapter that
//! probes and resolves flights markets. adsb.lol throttles one client hard (420/429
//! after a few quick calls), so the calls are spaced out and a throttle answer pauses
//! all of them, including callers already waiting for a slot; an oracle call then
//! waits for its turn instead of failing.
use std::sync::Mutex;
use std::time::Duration;

use tokio::time::Instant;

const SPACING: Duration = Duration::from_secs(5);
const THROTTLE_PAUSE: Duration = Duration::from_secs(120);

struct Gate {
    next: Option<Instant>,
    /// Bumped by every throttle answer: a caller whose slot predates one re-queues.
    epoch: u64,
}

static GATE: Mutex<Gate> = Mutex::new(Gate {
    next: None,
    epoch: 0,
});

fn gate() -> std::sync::MutexGuard<'static, Gate> {
    GATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// The next free slot and the throttle epoch it was taken in.
fn reserve() -> (Instant, u64) {
    let mut g = gate();
    let at = g.next.map_or_else(Instant::now, |n| n.max(Instant::now()));
    g.next = Some(at + SPACING);
    (at, g.epoch)
}

/// Wait until this caller may call adsb.lol; callers get consecutive slots.
pub async fn wait_turn() {
    loop {
        let (at, epoch) = reserve();
        tokio::time::sleep_until(at).await;
        if gate().epoch == epoch {
            return;
        }
    }
}

/// adsb.lol answered a throttle (420, 429 or 503): every caller waits out the pause.
pub fn throttled() {
    let mut g = gate();
    let until = Instant::now() + THROTTLE_PAUSE;
    g.next = Some(g.next.map_or(until, |n| n.max(until)));
    g.epoch += 1;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn calls_are_spaced_and_a_throttle_pauses_everyone() {
        let t0 = Instant::now();
        wait_turn().await;
        wait_turn().await;
        assert!(
            Instant::now() - t0 >= SPACING,
            "the second call waits one spacing"
        );

        // A caller already waiting for its slot when the throttle lands waits out the pause too.
        let waiter = tokio::spawn(async {
            wait_turn().await;
            Instant::now()
        });
        tokio::task::yield_now().await;
        let throttled_at = Instant::now();
        throttled();
        let woke = waiter.await.unwrap();
        assert!(
            woke - throttled_at >= THROTTLE_PAUSE,
            "no call inside the pause"
        );
    }
}
