//! Program address, PDAs and the engine's instruction builders. Every builder is
//! made from the program crate's own generated client types: `market::accounts::*`
//! gives the account metas in the program's exact order with its signer and
//! writable flags, `market::instruction::*` the data (discriminator plus borsh
//! args), so a builder cannot drift from the program. buy, sell and sessions are
//! built on the web with the TS client; the engine needs the keeper, admin and
//! crank set.
use std::str::FromStr;

use anchor_lang::solana_program::{instruction::Instruction, pubkey::Pubkey, system_program};
use anchor_lang::{InstructionData, ToAccountMetas};
use sha2::{Digest, Sha256};

pub use market::state::OpenMarketParams;

pub const TOKEN_PROGRAM_ID_STR: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub const INSTRUCTIONS_SYSVAR_STR: &str = "Sysvar1nstructions1111111111111111111111111";

pub fn program_id() -> Pubkey {
    market::ID
}
pub fn token_program_id() -> Pubkey {
    Pubkey::from_str(TOKEN_PROGRAM_ID_STR).expect("valid token program id")
}
pub fn instructions_sysvar_id() -> Pubkey {
    Pubkey::from_str(INSTRUCTIONS_SYSVAR_STR).expect("valid instructions sysvar id")
}

/// Anchor instruction discriminator: sha256("global:<name>")[0..8] (tests and logs).
pub fn discriminator(name: &str) -> [u8; 8] {
    let hash = Sha256::digest(format!("global:{name}").as_bytes());
    let mut out = [0u8; 8];
    out.copy_from_slice(&hash[..8]);
    out
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &program_id()).0
}

pub fn config_pda() -> Pubkey {
    pda(&[b"config"])
}
pub fn collateral_vault_pda() -> Pubkey {
    pda(&[b"vault_collateral"])
}
pub fn seed_reserve_pda() -> Pubkey {
    pda(&[b"seed_reserve"])
}
pub fn market_pda(market_id: u64) -> Pubkey {
    pda(&[b"market", &market_id.to_le_bytes()])
}
pub fn position_pda(market: &Pubkey, owner: &Pubkey) -> Pubkey {
    pda(&[b"position", market.as_ref(), owner.as_ref()])
}
pub fn proposal_pda(market: &Pubkey, round: u32) -> Pubkey {
    pda(&[b"proposal", market.as_ref(), &round.to_le_bytes()])
}
pub fn bond_escrow_pda(market: &Pubkey) -> Pubkey {
    pda(&[b"bond_escrow", market.as_ref()])
}
pub fn exit_order_pda(market: &Pubkey, owner: &Pubkey, outcome: u8, direction: u8) -> Pubkey {
    pda(&[
        b"exit_order",
        market.as_ref(),
        owner.as_ref(),
        &[outcome, direction],
    ])
}

fn ix(accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: accounts.to_account_metas(None),
        data: data.data(),
    }
}

// --- Keeper ------------------------------------------------------------------

/// Open a pool: the seed (params.seed_shares, 0 = the Config default) comes from the reserve.
pub fn open_market_ix(keeper: &Pubkey, params: OpenMarketParams) -> Instruction {
    ix(
        market::accounts::OpenMarket {
            keeper: *keeper,
            config: config_pda(),
            market: market_pda(params.market_id),
            collateral_vault: collateral_vault_pda(),
            seed_reserve: seed_reserve_pda(),
            token_program: token_program_id(),
            system_program: system_program::ID,
        },
        market::instruction::OpenMarket { params },
    )
}

/// Resolve a direct market; the oracle's Ed25519 attestation must sit directly before it.
pub fn resolve_ix(
    keeper: &Pubkey,
    market_id: u64,
    winning_outcome: u8,
    observed_value: i64,
    observed_at: i64,
) -> Instruction {
    ix(
        market::accounts::Resolve {
            keeper: *keeper,
            config: config_pda(),
            market: market_pda(market_id),
            collateral_vault: collateral_vault_pda(),
            seed_reserve: seed_reserve_pda(),
            instructions_sysvar: instructions_sysvar_id(),
            token_program: token_program_id(),
        },
        market::instruction::Resolve {
            winning_outcome,
            observed_value,
            observed_at,
        },
    )
}

/// Void by the keeper (reasons 1, 2, 5, 6) or the admin (also 3).
pub fn void_market_ix(authority: &Pubkey, market_id: u64, reason: u8) -> Instruction {
    ix(
        market::accounts::VoidMarket {
            authority: *authority,
            config: config_pda(),
            market: market_pda(market_id),
            collateral_vault: collateral_vault_pda(),
            seed_reserve: seed_reserve_pda(),
            token_program: token_program_id(),
        },
        market::instruction::VoidMarket { reason },
    )
}

pub fn force_void_ix(payer: &Pubkey, market_id: u64) -> Instruction {
    ix(
        market::accounts::ForceVoid {
            payer: *payer,
            config: config_pda(),
            market: market_pda(market_id),
            collateral_vault: collateral_vault_pda(),
            seed_reserve: seed_reserve_pda(),
            token_program: token_program_id(),
        },
        market::instruction::ForceVoid {},
    )
}

/// Halt trading: hold 1 early halt (keeper or admin), 2 admin hold (admin only).
pub fn suspend_market_ix(authority: &Pubkey, market_id: u64, hold_kind: u8) -> Instruction {
    ix(
        market::accounts::SuspendMarket {
            authority: *authority,
            config: config_pda(),
            market: market_pda(market_id),
        },
        market::instruction::SuspendMarket { hold_kind },
    )
}

/// Reopen a halted market (admin only).
pub fn unsuspend_market_ix(admin: &Pubkey, market_id: u64) -> Instruction {
    ix(
        market::accounts::UnsuspendMarket {
            admin: *admin,
            config: config_pda(),
            market: market_pda(market_id),
        },
        market::instruction::UnsuspendMarket {},
    )
}

// --- Cranks --------------------------------------------------------------------

/// Pay a position its due and close it; the rent returns to `rent_payer` (the owner).
pub fn claim_ix(
    cranker: &Pubkey,
    market_id: u64,
    owner: &Pubkey,
    owner_usdc: &Pubkey,
    rent_payer: &Pubkey,
) -> Instruction {
    let market = market_pda(market_id);
    ix(
        market::accounts::Claim {
            cranker: *cranker,
            owner: *owner,
            rent_payer: *rent_payer,
            config: config_pda(),
            market,
            position: position_pda(&market, owner),
            owner_usdc: *owner_usdc,
            collateral_vault: collateral_vault_pda(),
            token_program: token_program_id(),
        },
        market::instruction::Claim {},
    )
}

/// Close a claimed out market: dust to the reserve, the bond escrow closed when the
/// market ever had a proposal, the rent back to the keeper.
pub fn close_market_ix(
    payer: &Pubkey,
    market_id: u64,
    keeper: &Pubkey,
    had_proposal: bool,
) -> Instruction {
    let market = market_pda(market_id);
    ix(
        market::accounts::CloseMarket {
            payer: *payer,
            config: config_pda(),
            market,
            collateral_vault: collateral_vault_pda(),
            seed_reserve: seed_reserve_pda(),
            bond_escrow: had_proposal.then(|| bond_escrow_pda(&market)),
            rent_recipient: *keeper,
            token_program: token_program_id(),
        },
        market::instruction::CloseMarket {},
    )
}

// --- Optimistic resolution (spec 0017) ------------------------------------------

/// Propose an outcome; the oracle's GEVPROP1 attestation must sit directly before it.
#[allow(clippy::too_many_arguments)]
pub fn propose_outcome_ix(
    proposer: &Pubkey,
    usdc_mint: &Pubkey,
    market_id: u64,
    round: u32,
    outcome: u8,
    observed_value: i64,
    evidence_hash: [u8; 32],
    is_early: bool,
) -> Instruction {
    let market = market_pda(market_id);
    ix(
        market::accounts::ProposeOutcome {
            proposer: *proposer,
            config: config_pda(),
            market,
            proposal: proposal_pda(&market, round),
            bond_escrow: bond_escrow_pda(&market),
            seed_reserve: seed_reserve_pda(),
            usdc_mint: *usdc_mint,
            instructions_sysvar: instructions_sysvar_id(),
            token_program: token_program_id(),
            system_program: system_program::ID,
        },
        market::instruction::ProposeOutcome {
            round,
            outcome,
            observed_value,
            evidence_hash,
            is_early,
        },
    )
}

/// The accounts finalize, decide and expire share.
fn settle_accounts(
    authority: &Pubkey,
    market_id: u64,
    round: u32,
    proposer: &Pubkey,
    disputer_usdc: Option<Pubkey>,
) -> market::accounts::SettleProposal {
    let market = market_pda(market_id);
    market::accounts::SettleProposal {
        authority: *authority,
        config: config_pda(),
        market,
        proposal: proposal_pda(&market, round),
        proposer: *proposer,
        bond_escrow: bond_escrow_pda(&market),
        collateral_vault: collateral_vault_pda(),
        seed_reserve: seed_reserve_pda(),
        disputer_usdc,
        token_program: token_program_id(),
    }
}

pub fn finalize_proposal_ix(
    authority: &Pubkey,
    market_id: u64,
    round: u32,
    proposer: &Pubkey,
) -> Instruction {
    ix(
        settle_accounts(authority, market_id, round, proposer, None),
        market::instruction::FinalizeProposal {},
    )
}

/// Admin: 1 upheld, 2 overturned (to `outcome`), 3 rejected, 4 void.
#[allow(clippy::too_many_arguments)]
pub fn decide_dispute_ix(
    admin: &Pubkey,
    market_id: u64,
    round: u32,
    proposer: &Pubkey,
    disputer_usdc: Option<Pubkey>,
    decision: u8,
    outcome: u8,
) -> Instruction {
    ix(
        settle_accounts(admin, market_id, round, proposer, disputer_usdc),
        market::instruction::DecideDispute { decision, outcome },
    )
}

pub fn expire_dispute_ix(
    authority: &Pubkey,
    market_id: u64,
    round: u32,
    proposer: &Pubkey,
    disputer_usdc: Pubkey,
) -> Instruction {
    ix(
        settle_accounts(authority, market_id, round, proposer, Some(disputer_usdc)),
        market::instruction::ExpireDispute {},
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builders_carry_the_program_discriminators_and_exact_account_flags() {
        let keeper = Pubkey::new_unique();
        let open = open_market_ix(
            &keeper,
            OpenMarketParams {
                market_id: 7,
                outcome_count: 3,
                seed_shares: 0,
                resolve_at: 100,
                trading_closes_at: 50,
                binding_hash: [7u8; 32],
                latitude_e6: 52_520_000,
                longitude_e6: 13_405_000,
                creator: Pubkey::default(),
                resolution_mode: 1,
            },
        );
        assert_eq!(open.program_id, program_id());
        assert_eq!(open.data[..8], discriminator("open_market"));
        assert_eq!(open.data[8..16], 7u64.to_le_bytes());
        assert_eq!(open.data[16], 3);
        assert_eq!(open.accounts.len(), 7);
        assert!(open.accounts[0].is_signer && open.accounts[0].is_writable); // keeper pays rent
        assert!(open.accounts[1].is_writable); // config: total_booked
        assert_eq!(open.accounts[2].pubkey, market_pda(7));
        assert_eq!(open.accounts[4].pubkey, seed_reserve_pda());

        let resolve = resolve_ix(&keeper, 7, 2, -5, 1_800_000_000);
        assert_eq!(resolve.data[..8], discriminator("resolve"));
        assert_eq!(resolve.data[8], 2);
        assert_eq!(resolve.accounts[5].pubkey, instructions_sysvar_id());

        let halt = suspend_market_ix(&keeper, 7, 1);
        assert_eq!(halt.data[..8], discriminator("suspend_market"));
        assert_eq!(halt.data[8], 1);
        assert_eq!(void_market_ix(&keeper, 7, 6).data[8], 6);
    }

    #[test]
    fn close_passes_the_escrow_only_after_a_proposal_and_settle_accounts_are_ordered() {
        let payer = Pubkey::new_unique();
        let keeper = Pubkey::new_unique();
        let without = close_market_ix(&payer, 9, &keeper, false);
        let with = close_market_ix(&payer, 9, &keeper, true);
        // An absent optional account is the program id placeholder.
        assert_eq!(without.accounts[5].pubkey, program_id());
        assert_eq!(with.accounts[5].pubkey, bond_escrow_pda(&market_pda(9)));
        assert_eq!(with.accounts[6].pubkey, keeper);

        let proposer = Pubkey::new_unique();
        let fin = finalize_proposal_ix(&payer, 9, 2, &proposer);
        assert_eq!(fin.accounts[3].pubkey, proposal_pda(&market_pda(9), 2));
        assert_eq!(fin.accounts[4].pubkey, proposer);
        let d = decide_dispute_ix(&payer, 9, 2, &proposer, Some(keeper), 2, 1);
        assert_eq!(d.data[..8], discriminator("decide_dispute"));
        assert_eq!(&d.data[8..10], &[2, 1]);
        assert_eq!(d.accounts[8].pubkey, keeper);
        let p = propose_outcome_ix(&payer, &keeper, 9, 2, 1, 42, [5u8; 32], true);
        assert_eq!(p.data[..8], discriminator("propose_outcome"));
        assert_eq!(&p.data[8..12], &2u32.to_le_bytes());
    }
}

// --- Conditional exits (spec 0019 AC-32) ----------------------------------------

/// Sell a due exit order for its owner; `creator_usdc` when the creator earns a fee part.
#[allow(clippy::too_many_arguments)]
pub fn execute_exit_order_ix(
    cranker: &Pubkey,
    market: &Pubkey,
    owner: &Pubkey,
    outcome: u8,
    direction: u8,
    owner_usdc: &Pubkey,
    treasury_usdc: &Pubkey,
    creator_usdc: Option<Pubkey>,
) -> Instruction {
    ix(
        market::accounts::ExecuteExitOrder {
            cranker: *cranker,
            owner: *owner,
            config: config_pda(),
            market: *market,
            position: position_pda(market, owner),
            exit_order: exit_order_pda(market, owner, outcome, direction),
            owner_usdc: *owner_usdc,
            collateral_vault: collateral_vault_pda(),
            seed_reserve: seed_reserve_pda(),
            treasury_usdc: *treasury_usdc,
            creator_usdc,
            token_program: token_program_id(),
        },
        market::instruction::ExecuteExitOrder {},
    )
}

/// Clear an exit order whose market is final or closed (anyone may); rent to the owner.
pub fn clear_exit_order_ix(
    cranker: &Pubkey,
    market: &Pubkey,
    owner: &Pubkey,
    outcome: u8,
    direction: u8,
) -> Instruction {
    ix(
        market::accounts::CancelExitOrder {
            authority: *cranker,
            owner: *owner,
            session: None,
            market: *market,
            exit_order: exit_order_pda(market, owner, outcome, direction),
        },
        market::instruction::CancelExitOrder {},
    )
}

/// The associated token program's idempotent create: `owner`'s account for `mint`,
/// paid by `payer` (a no-op when it exists).
pub fn create_ata_idempotent_ix(payer: &Pubkey, owner: &Pubkey, mint: &Pubkey) -> Instruction {
    use anchor_lang::solana_program::instruction::AccountMeta;
    let ata_program = Pubkey::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    Instruction {
        program_id: ata_program,
        accounts: vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new(crate::agent::associated_token(owner, mint), false),
            AccountMeta::new_readonly(*owner, false),
            AccountMeta::new_readonly(*mint, false),
            AccountMeta::new_readonly(system_program::ID, false),
            AccountMeta::new_readonly(token_program_id(), false),
        ],
        data: vec![1],
    }
}
