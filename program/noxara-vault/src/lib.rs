use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};

// Placeholder program id. Replace after `anchor keys sync` before any deploy.
declare_id!("11111111111111111111111111111111");

#[program]
pub mod noxara_vault {
    use super::*;

    pub fn initialize(
        ctx: Context<Initialize>,
        split: FeeSplit,
        treasury: Pubkey,
        team: Pubkey,
        keeper: Pubkey,
    ) -> Result<()> {
        split.validate()?;
        let config = &mut ctx.accounts.config;
        config.creator = ctx.accounts.creator.key();
        config.mint = ctx.accounts.mint.key();
        config.treasury = treasury;
        config.team = team;
        config.keeper = keeper;
        config.split = split;
        config.total_distributed_lamports = 0;
        config.bump = ctx.bumps.config;
        Ok(())
    }

    pub fn update_split(ctx: Context<UpdateSplit>, split: FeeSplit) -> Result<()> {
        split.validate()?;
        ctx.accounts.config.split = split;
        Ok(())
    }

    /// Distributes SOL already sitting in the config PDA.
    /// Creator, treasury, and team buckets are paid directly.
    /// Buyback burn and holder reward buckets stay in the PDA for the keeper
    /// to execute swap plus burn and holder distribution in follow up txs.
    pub fn distribute(ctx: Context<Distribute>, amount_lamports: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(amount_lamports > 0, NoxaraError::ZeroAmount);
        require!(
            config.to_account_info().lamports() >= amount_lamports,
            NoxaraError::InsufficientVaultBalance
        );
        require_keys_eq!(ctx.accounts.creator.key(), config.creator, NoxaraError::WrongCreator);
        require_keys_eq!(ctx.accounts.treasury.key(), config.treasury, NoxaraError::WrongTreasury);
        require_keys_eq!(ctx.accounts.team.key(), config.team, NoxaraError::WrongTeam);

        let creator_amount = share(amount_lamports, config.split.creator_bps);
        let treasury_amount = share(amount_lamports, config.split.treasury_bps);
        let team_amount = share(amount_lamports, config.split.team_bps);
        let mint = config.mint;
        let creator = config.creator;
        let bump = config.bump;
        let seeds: &[&[u8]] = &[b"noxara-vault", mint.as_ref(), creator.as_ref(), &[bump]];
        let signer_seeds: &[&[&[u8]]] = &[seeds];

        pay(&ctx.accounts.config, &ctx.accounts.creator, &ctx.accounts.system_program, creator_amount, signer_seeds)?;
        pay(&ctx.accounts.config, &ctx.accounts.treasury, &ctx.accounts.system_program, treasury_amount, signer_seeds)?;
        pay(&ctx.accounts.config, &ctx.accounts.team, &ctx.accounts.system_program, team_amount, signer_seeds)?;

        let config = &mut ctx.accounts.config;
        config.total_distributed_lamports = config
            .total_distributed_lamports
            .checked_add(amount_lamports)
            .ok_or(NoxaraError::MathOverflow)?;
        emit!(Distributed {
            mint: config.mint,
            amount_lamports,
            creator_amount,
            buyback_burn_amount: share(amount_lamports, config.split.buyback_burn_bps),
            holder_rewards_amount: share(amount_lamports, config.split.holder_rewards_bps),
            treasury_amount,
            team_amount,
        });
        Ok(())
    }
}

fn share(amount: u64, bps: u16) -> u64 {
    ((amount as u128) * (bps as u128) / 10_000u128) as u64
}

fn pay<'info>(
    from: &Account<'info, VaultConfig>,
    to: &AccountInfo<'info>,
    system_program: &Program<'info, System>,
    amount: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    if amount == 0 { return Ok(()); }
    transfer(
        CpiContext::new_with_signer(
            system_program.to_account_info(),
            Transfer { from: from.to_account_info(), to: to.clone() },
            signer_seeds,
        ),
        amount,
    )
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct FeeSplit {
    pub creator_bps: u16,
    pub buyback_burn_bps: u16,
    pub holder_rewards_bps: u16,
    pub treasury_bps: u16,
    pub team_bps: u16,
}

impl FeeSplit {
    fn validate(&self) -> Result<()> {
        let total = self.creator_bps as u32
            + self.buyback_burn_bps as u32
            + self.holder_rewards_bps as u32
            + self.treasury_bps as u32
            + self.team_bps as u32;
        require!(total == 10_000, NoxaraError::InvalidSplit);
        Ok(())
    }
}

#[account]
pub struct VaultConfig {
    pub creator: Pubkey,
    pub mint: Pubkey,
    pub treasury: Pubkey,
    pub team: Pubkey,
    pub keeper: Pubkey,
    pub split: FeeSplit,
    pub total_distributed_lamports: u64,
    pub bump: u8,
}

impl VaultConfig {
    pub const LEN: usize = 8 + 32 * 5 + 2 * 5 + 8 + 1;
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    /// CHECK: mint public key only, token account validation happens in launch flow.
    pub mint: UncheckedAccount<'info>,
    #[account(
        init,
        payer = creator,
        space = VaultConfig::LEN,
        seeds = [b"noxara-vault", mint.key().as_ref(), creator.key().as_ref()],
        bump
    )]
    pub config: Account<'info, VaultConfig>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateSplit<'info> {
    pub creator: Signer<'info>,
    #[account(mut, has_one = creator, seeds = [b"noxara-vault", config.mint.as_ref(), creator.key().as_ref()], bump = config.bump)]
    pub config: Account<'info, VaultConfig>,
}

#[derive(Accounts)]
pub struct Distribute<'info> {
    #[account(address = config.keeper)]
    pub keeper: Signer<'info>,
    #[account(mut, seeds = [b"noxara-vault", config.mint.as_ref(), config.creator.as_ref()], bump = config.bump)]
    pub config: Account<'info, VaultConfig>,
    /// CHECK: checked against config.creator in instruction.
    #[account(mut)]
    pub creator: UncheckedAccount<'info>,
    /// CHECK: checked against config.treasury in instruction.
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: checked against config.team in instruction.
    #[account(mut)]
    pub team: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[event]
pub struct Distributed {
    pub mint: Pubkey,
    pub amount_lamports: u64,
    pub creator_amount: u64,
    pub buyback_burn_amount: u64,
    pub holder_rewards_amount: u64,
    pub treasury_amount: u64,
    pub team_amount: u64,
}

#[error_code]
pub enum NoxaraError {
    #[msg("Fee split must total 10000 bps")]
    InvalidSplit,
    #[msg("Amount must be above zero")]
    ZeroAmount,
    #[msg("Vault balance is too low")]
    InsufficientVaultBalance,
    #[msg("Wrong creator account")]
    WrongCreator,
    #[msg("Wrong treasury account")]
    WrongTreasury,
    #[msg("Wrong team account")]
    WrongTeam,
    #[msg("Math overflow")]
    MathOverflow,
}
