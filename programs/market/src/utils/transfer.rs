//! TestUSDC flows: from a user (the owner signs, or the session PDA as SPL
//! delegate), and from a program owned account (the Config PDA signs for the
//! collateral vault, the seed reserve and the bond escrows).
use anchor_lang::prelude::*;
use anchor_spl::token::{self, CloseAccount, Transfer};

use crate::constants::{CONFIG_SEED, SESSION_SEED};

pub fn usdc_from_user<'info>(
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    token::transfer(
        CpiContext::new(
            *token_program.key,
            Transfer {
                from: from.clone(),
                to: to.clone(),
                authority: authority.clone(),
            },
        ),
        amount,
    )
}

/// Transfer from the owner's account, authorized by the session PDA (SPL delegate).
#[allow(clippy::too_many_arguments)]
pub fn usdc_from_user_via_session<'info>(
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    session: &AccountInfo<'info>,
    owner: &Pubkey,
    session_key: &Pubkey,
    bump: u8,
    token_program: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let seeds: &[&[&[u8]]] = &[&[SESSION_SEED, owner.as_ref(), session_key.as_ref(), &[bump]]];
    token::transfer(
        CpiContext::new_with_signer(
            *token_program.key,
            Transfer {
                from: from.clone(),
                to: to.clone(),
                authority: session.clone(),
            },
            seeds,
        ),
        amount,
    )
}

/// Transfer out of an account whose authority is the Config PDA.
pub fn usdc_from_program<'info>(
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    config: &AccountInfo<'info>,
    config_bump: u8,
    token_program: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[config_bump]]];
    token::transfer(
        CpiContext::new_with_signer(
            *token_program.key,
            Transfer {
                from: from.clone(),
                to: to.clone(),
                authority: config.clone(),
            },
            seeds,
        ),
        amount,
    )
}

/// Close an empty token account whose authority is the Config PDA.
pub fn close_program_token_account<'info>(
    account: &AccountInfo<'info>,
    destination: &AccountInfo<'info>,
    config: &AccountInfo<'info>,
    config_bump: u8,
    token_program: &AccountInfo<'info>,
) -> Result<()> {
    let seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[config_bump]]];
    token::close_account(CpiContext::new_with_signer(
        *token_program.key,
        CloseAccount {
            account: account.clone(),
            destination: destination.clone(),
            authority: config.clone(),
        },
        seeds,
    ))
}
