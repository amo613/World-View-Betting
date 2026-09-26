/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/market.json`.
 */
export type Market = {
  address: "2ZEq8L6JRFbgKbiLHM9cBPPjCuBEC5yBbeTt1F4ti8t9";
  metadata: {
    name: "market";
    version: "0.1.0";
    spec: "0.1.0";
    description: "God's Eye View Prediction Market: parimutuel pool markets, optimistic resolution, refunds, fees";
  };
  instructions: [
    {
      name: "buy";
      discriminator: [102, 6, 61, 18, 1, 218, 235, 234];
      accounts: [
        {
          name: "authority";
          docs: [
            "The owner directly, or the session key; pays rent for a new position and the tx fee.",
          ];
          writable: true;
          signer: true;
        },
        {
          name: "owner";
        },
        {
          name: "session";
          writable: true;
          optional: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [115, 101, 115, 115, 105, 111, 110];
              },
              {
                kind: "account";
                path: "owner";
              },
              {
                kind: "account";
                path: "authority";
              },
            ];
          };
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "position";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 111, 115, 105, 116, 105, 111, 110];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "owner";
              },
            ];
          };
        },
        {
          name: "ownerUsdc";
          writable: true;
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "treasuryUsdc";
          writable: true;
        },
        {
          name: "creatorUsdc";
          docs: ["The market creator's account; needed only when the creator is owed a fee part."];
          writable: true;
          optional: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "outcome";
          type: "u8";
        },
        {
          name: "amount";
          type: "u64";
        },
        {
          name: "minSharesOut";
          type: "u64";
        },
      ];
    },
    {
      name: "cancelExitOrder";
      discriminator: [30, 67, 137, 238, 159, 49, 251, 70];
      accounts: [
        {
          name: "authority";
          signer: true;
        },
        {
          name: "owner";
          writable: true;
        },
        {
          name: "session";
          optional: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [115, 101, 115, 115, 105, 111, 110];
              },
              {
                kind: "account";
                path: "owner";
              },
              {
                kind: "account";
                path: "authority";
              },
            ];
          };
        },
        {
          name: "market";
        },
        {
          name: "exitOrder";
          writable: true;
        },
      ];
      args: [];
    },
    {
      name: "claim";
      discriminator: [62, 198, 214, 193, 213, 159, 108, 210];
      accounts: [
        {
          name: "cranker";
          signer: true;
        },
        {
          name: "owner";
        },
        {
          name: "rentPayer";
          writable: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "position";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 111, 115, 105, 116, 105, 111, 110];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "owner";
              },
            ];
          };
        },
        {
          name: "ownerUsdc";
          writable: true;
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [];
    },
    {
      name: "closeMarket";
      discriminator: [88, 154, 248, 186, 48, 14, 123, 244];
      accounts: [
        {
          name: "payer";
          docs: ["Anyone: pays the fee, no authority."];
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "bondEscrow";
          docs: ["The market's bond escrow; required once the market has had a proposal."];
          writable: true;
          optional: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 111, 110, 100, 95, 101, 115, 99, 114, 111, 119];
              },
              {
                kind: "account";
                path: "market";
              },
            ];
          };
        },
        {
          name: "rentRecipient";
          writable: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [];
    },
    {
      name: "createSession";
      discriminator: [242, 193, 143, 179, 150, 25, 122, 227];
      accounts: [
        {
          name: "owner";
          writable: true;
          signer: true;
        },
        {
          name: "sessionKey";
        },
        {
          name: "session";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [115, 101, 115, 115, 105, 111, 110];
              },
              {
                kind: "account";
                path: "owner";
              },
              {
                kind: "account";
                path: "sessionKey";
              },
            ];
          };
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "expiresTs";
          type: "i64";
        },
        {
          name: "maxSpendUsd";
          type: "u64";
        },
      ];
    },
    {
      name: "decideDispute";
      docs: ["Admin: 1 upheld, 2 overturned (to `outcome`), 3 rejected, 4 void."];
      discriminator: [67, 202, 230, 141, 182, 152, 203, 229];
      accounts: [
        {
          name: "authority";
          docs: ["Anyone for finalize and expire; the admin for decide."];
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
          relations: ["proposal"];
        },
        {
          name: "proposal";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 114, 111, 112, 111, 115, 97, 108];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "proposal.round";
                account: "proposal";
              },
            ];
          };
        },
        {
          name: "proposer";
          writable: true;
        },
        {
          name: "bondEscrow";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 111, 110, 100, 95, 101, 115, 99, 114, 111, 119];
              },
              {
                kind: "account";
                path: "market";
              },
            ];
          };
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "disputerUsdc";
          docs: ["The disputer's token account; required whenever a disputer is owed a bond."];
          writable: true;
          optional: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [
        {
          name: "decision";
          type: "u8";
        },
        {
          name: "outcome";
          type: "u8";
        },
      ];
    },
    {
      name: "disputeProposal";
      discriminator: [243, 93, 145, 52, 145, 32, 171, 103];
      accounts: [
        {
          name: "disputer";
          docs: [
            "The position owner's main wallet: the position is derived from this key, so a",
            "session key (which holds no position) can never dispute (spec 0017 AC-14).",
          ];
          signer: true;
        },
        {
          name: "config";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
          relations: ["proposal"];
        },
        {
          name: "proposal";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 114, 111, 112, 111, 115, 97, 108];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "proposal.round";
                account: "proposal";
              },
            ];
          };
        },
        {
          name: "position";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 111, 115, 105, 116, 105, 111, 110];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "disputer";
              },
            ];
          };
        },
        {
          name: "disputerUsdc";
          writable: true;
        },
        {
          name: "bondEscrow";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 111, 110, 100, 95, 101, 115, 99, 114, 111, 119];
              },
              {
                kind: "account";
                path: "market";
              },
            ];
          };
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [
        {
          name: "reasonHash";
          type: {
            array: ["u8", 32];
          };
        },
      ];
    },
    {
      name: "executeExitOrder";
      docs: ["Permissionless: sells a due order, paid to its owner."];
      discriminator: [179, 42, 39, 46, 103, 75, 229, 219];
      accounts: [
        {
          name: "cranker";
          writable: true;
          signer: true;
        },
        {
          name: "owner";
          writable: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "position";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 111, 115, 105, 116, 105, 111, 110];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "owner";
              },
            ];
          };
        },
        {
          name: "exitOrder";
          writable: true;
        },
        {
          name: "ownerUsdc";
          writable: true;
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "treasuryUsdc";
          writable: true;
        },
        {
          name: "creatorUsdc";
          writable: true;
          optional: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [];
    },
    {
      name: "expireDispute";
      discriminator: [241, 116, 178, 182, 234, 173, 61, 120];
      accounts: [
        {
          name: "authority";
          docs: ["Anyone for finalize and expire; the admin for decide."];
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
          relations: ["proposal"];
        },
        {
          name: "proposal";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 114, 111, 112, 111, 115, 97, 108];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "proposal.round";
                account: "proposal";
              },
            ];
          };
        },
        {
          name: "proposer";
          writable: true;
        },
        {
          name: "bondEscrow";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 111, 110, 100, 95, 101, 115, 99, 114, 111, 119];
              },
              {
                kind: "account";
                path: "market";
              },
            ];
          };
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "disputerUsdc";
          docs: ["The disputer's token account; required whenever a disputer is owed a bond."];
          writable: true;
          optional: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [];
    },
    {
      name: "finalizeProposal";
      discriminator: [23, 68, 51, 167, 109, 173, 187, 164];
      accounts: [
        {
          name: "authority";
          docs: ["Anyone for finalize and expire; the admin for decide."];
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
          relations: ["proposal"];
        },
        {
          name: "proposal";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 114, 111, 112, 111, 115, 97, 108];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "proposal.round";
                account: "proposal";
              },
            ];
          };
        },
        {
          name: "proposer";
          writable: true;
        },
        {
          name: "bondEscrow";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 111, 110, 100, 95, 101, 115, 99, 114, 111, 119];
              },
              {
                kind: "account";
                path: "market";
              },
            ];
          };
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "disputerUsdc";
          docs: ["The disputer's token account; required whenever a disputer is owed a bond."];
          writable: true;
          optional: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [];
    },
    {
      name: "forceVoid";
      discriminator: [183, 190, 81, 57, 139, 165, 45, 176];
      accounts: [
        {
          name: "payer";
          docs: ["Anyone: pays the transaction fee, no authority."];
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [];
    },
    {
      name: "fundReserve";
      docs: ["Anyone can top up the seed reserve (the deploy script funds it once)."];
      discriminator: [17, 82, 71, 222, 117, 210, 58, 12];
      accounts: [
        {
          name: "funder";
          signer: true;
        },
        {
          name: "config";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "funderUsdc";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [
        {
          name: "amount";
          type: "u64";
        },
      ];
    },
    {
      name: "initConfig";
      discriminator: [23, 235, 115, 232, 168, 96, 1, 231];
      accounts: [
        {
          name: "admin";
          writable: true;
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "usdcMint";
        },
        {
          name: "treasuryUsdc";
        },
        {
          name: "collateralVault";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [118, 97, 117, 108, 116, 95, 99, 111, 108, 108, 97, 116, 101, 114, 97, 108];
              },
            ];
          };
        },
        {
          name: "seedReserve";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [115, 101, 101, 100, 95, 114, 101, 115, 101, 114, 118, 101];
              },
            ];
          };
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "params";
          type: {
            defined: {
              name: "configParams";
            };
          };
        },
      ];
    },
    {
      name: "openMarket";
      discriminator: [116, 19, 123, 75, 217, 244, 69, 44];
      accounts: [
        {
          name: "keeper";
          writable: true;
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "arg";
                path: "params.marketId";
              },
            ];
          };
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "params";
          type: {
            defined: {
              name: "openMarketParams";
            };
          };
        },
      ];
    },
    {
      name: "placeExitOrder";
      docs: [
        "Sell up to `shares` of `outcome` once its chance is at or above (direction 0)",
        "or at or below (1) `trigger_bps`, for at least `min_payout`; replaces the",
        "owner's order of the same outcome and direction.",
      ];
      discriminator: [199, 143, 205, 91, 174, 135, 76, 176];
      accounts: [
        {
          name: "authority";
          docs: ["The owner directly, or the session key; pays the order's rent."];
          writable: true;
          signer: true;
        },
        {
          name: "owner";
        },
        {
          name: "session";
          optional: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [115, 101, 115, 115, 105, 111, 110];
              },
              {
                kind: "account";
                path: "owner";
              },
              {
                kind: "account";
                path: "authority";
              },
            ];
          };
        },
        {
          name: "config";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "position";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 111, 115, 105, 116, 105, 111, 110];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "owner";
              },
            ];
          };
        },
        {
          name: "exitOrder";
          writable: true;
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "outcome";
          type: "u8";
        },
        {
          name: "direction";
          type: "u8";
        },
        {
          name: "triggerBps";
          type: "u16";
        },
        {
          name: "shares";
          type: "u64";
        },
        {
          name: "minPayout";
          type: "u64";
        },
      ];
    },
    {
      name: "proposeOutcome";
      discriminator: [147, 78, 55, 89, 179, 236, 26, 248];
      accounts: [
        {
          name: "proposer";
          docs: ["The keeper or the admin; pays the proposal rent (returned when it settles)."];
          writable: true;
          signer: true;
        },
        {
          name: "config";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "proposal";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 114, 111, 112, 111, 115, 97, 108];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "arg";
                path: "round";
              },
            ];
          };
        },
        {
          name: "bondEscrow";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [98, 111, 110, 100, 95, 101, 115, 99, 114, 111, 119];
              },
              {
                kind: "account";
                path: "market";
              },
            ];
          };
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "usdcMint";
        },
        {
          name: "instructionsSysvar";
          address: "Sysvar1nstructions1111111111111111111111111";
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
        {
          name: "systemProgram";
          address: "11111111111111111111111111111111";
        },
      ];
      args: [
        {
          name: "round";
          type: "u32";
        },
        {
          name: "outcome";
          type: "u8";
        },
        {
          name: "observedValue";
          type: "i64";
        },
        {
          name: "evidenceHash";
          type: {
            array: ["u8", 32];
          };
        },
        {
          name: "isEarly";
          type: "bool";
        },
      ];
    },
    {
      name: "resolve";
      discriminator: [246, 150, 236, 206, 108, 63, 58, 10];
      accounts: [
        {
          name: "keeper";
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "instructionsSysvar";
          address: "Sysvar1nstructions1111111111111111111111111";
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [
        {
          name: "winningOutcome";
          type: "u8";
        },
        {
          name: "observedValue";
          type: "i64";
        },
        {
          name: "observedAt";
          type: "i64";
        },
      ];
    },
    {
      name: "revokeSession";
      discriminator: [86, 92, 198, 120, 144, 2, 7, 194];
      accounts: [
        {
          name: "owner";
          writable: true;
          signer: true;
          relations: ["session"];
        },
        {
          name: "session";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [115, 101, 115, 115, 105, 111, 110];
              },
              {
                kind: "account";
                path: "owner";
              },
              {
                kind: "account";
                path: "session.sessionKey";
                account: "session";
              },
            ];
          };
        },
      ];
      args: [];
    },
    {
      name: "sell";
      discriminator: [51, 230, 133, 164, 1, 127, 131, 173];
      accounts: [
        {
          name: "authority";
          writable: true;
          signer: true;
        },
        {
          name: "owner";
        },
        {
          name: "session";
          writable: true;
          optional: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [115, 101, 115, 115, 105, 111, 110];
              },
              {
                kind: "account";
                path: "owner";
              },
              {
                kind: "account";
                path: "authority";
              },
            ];
          };
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "position";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [112, 111, 115, 105, 116, 105, 111, 110];
              },
              {
                kind: "account";
                path: "market";
              },
              {
                kind: "account";
                path: "owner";
              },
            ];
          };
        },
        {
          name: "ownerUsdc";
          writable: true;
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "treasuryUsdc";
          writable: true;
        },
        {
          name: "creatorUsdc";
          writable: true;
          optional: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [
        {
          name: "outcome";
          type: "u8";
        },
        {
          name: "shares";
          type: "u64";
        },
        {
          name: "minProceeds";
          type: "u64";
        },
      ];
    },
    {
      name: "suspendMarket";
      docs: ["Halt trading: `hold_kind` 1 early halt (keeper or admin), 2 admin hold (admin)."];
      discriminator: [246, 27, 129, 46, 10, 196, 165, 118];
      accounts: [
        {
          name: "authority";
          signer: true;
        },
        {
          name: "config";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
      ];
      args: [
        {
          name: "holdKind";
          type: "u8";
        },
      ];
    },
    {
      name: "unsuspendMarket";
      docs: ["Reopen a halted market (admin only)."];
      discriminator: [79, 179, 138, 110, 67, 102, 169, 100];
      accounts: [
        {
          name: "admin";
          signer: true;
        },
        {
          name: "config";
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
      ];
      args: [];
    },
    {
      name: "updateConfig";
      discriminator: [29, 158, 252, 191, 10, 83, 219, 99];
      accounts: [
        {
          name: "admin";
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "treasuryUsdc";
          docs: ["The platform's fee sink from now on."];
        },
      ];
      args: [
        {
          name: "params";
          type: {
            defined: {
              name: "configParams";
            };
          };
        },
      ];
    },
    {
      name: "voidMarket";
      discriminator: [243, 175, 46, 124, 95, 101, 39, 69];
      accounts: [
        {
          name: "authority";
          docs: ["The keeper, or the admin (the takedown, reason 3)."];
          signer: true;
        },
        {
          name: "config";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [99, 111, 110, 102, 105, 103];
              },
            ];
          };
        },
        {
          name: "market";
          writable: true;
          pda: {
            seeds: [
              {
                kind: "const";
                value: [109, 97, 114, 107, 101, 116];
              },
              {
                kind: "account";
                path: "market.marketId";
                account: "market";
              },
            ];
          };
        },
        {
          name: "collateralVault";
          writable: true;
        },
        {
          name: "seedReserve";
          writable: true;
        },
        {
          name: "tokenProgram";
          address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        },
      ];
      args: [
        {
          name: "reason";
          type: "u8";
        },
      ];
    },
  ];
  accounts: [
    {
      name: "config";
      discriminator: [155, 12, 170, 224, 30, 250, 204, 130];
    },
    {
      name: "exitOrder";
      discriminator: [193, 69, 133, 134, 58, 17, 166, 50];
    },
    {
      name: "market";
      discriminator: [219, 190, 213, 55, 0, 227, 198, 154];
    },
    {
      name: "position";
      discriminator: [170, 188, 143, 228, 122, 64, 247, 208];
    },
    {
      name: "proposal";
      discriminator: [26, 94, 189, 187, 116, 136, 53, 33];
    },
    {
      name: "session";
      discriminator: [243, 81, 72, 115, 214, 188, 72, 144];
    },
  ];
  events: [
    {
      name: "claimed";
      discriminator: [217, 192, 123, 72, 108, 150, 248, 33];
    },
    {
      name: "disputeDecided";
      discriminator: [178, 61, 187, 30, 188, 104, 151, 97];
    },
    {
      name: "disputeExpired";
      discriminator: [28, 47, 191, 124, 204, 113, 101, 116];
    },
    {
      name: "exitOrderCancelled";
      discriminator: [212, 82, 232, 143, 229, 48, 61, 76];
    },
    {
      name: "exitOrderExecuted";
      discriminator: [171, 37, 160, 152, 146, 33, 8, 116];
    },
    {
      name: "exitOrderPlaced";
      discriminator: [178, 237, 119, 186, 58, 106, 224, 126];
    },
    {
      name: "marketClosed";
      discriminator: [86, 91, 119, 43, 94, 0, 217, 113];
    },
    {
      name: "marketOpened";
      discriminator: [98, 146, 98, 81, 117, 211, 121, 211];
    },
    {
      name: "marketResolved";
      discriminator: [89, 67, 230, 95, 143, 106, 199, 202];
    },
    {
      name: "marketStatusChanged";
      discriminator: [53, 72, 160, 209, 15, 222, 46, 157];
    },
    {
      name: "marketVoided";
      discriminator: [217, 12, 138, 39, 108, 75, 89, 26];
    },
    {
      name: "proposalCreated";
      discriminator: [186, 8, 160, 108, 81, 13, 51, 206];
    },
    {
      name: "proposalDisputed";
      discriminator: [151, 231, 102, 240, 245, 140, 212, 147];
    },
    {
      name: "proposalFinalized";
      discriminator: [159, 104, 210, 220, 86, 209, 61, 51];
    },
    {
      name: "reserveFunded";
      discriminator: [15, 45, 175, 239, 65, 137, 203, 230];
    },
    {
      name: "sessionCreated";
      discriminator: [107, 111, 254, 25, 21, 122, 220, 225];
    },
    {
      name: "sessionRevoked";
      discriminator: [90, 48, 35, 234, 203, 192, 126, 211];
    },
    {
      name: "traded";
      discriminator: [225, 202, 73, 175, 147, 43, 160, 150];
    },
  ];
  errors: [
    {
      code: 6000;
      name: "mathOverflow";
      msg: "Math overflow";
    },
    {
      code: 6001;
      name: "invalidParam";
      msg: "Invalid parameter";
    },
    {
      code: 6002;
      name: "invalidOutcome";
      msg: "Invalid outcome";
    },
    {
      code: 6003;
      name: "notAuthorized";
      msg: "Not authorized";
    },
    {
      code: 6004;
      name: "paused";
      msg: "Config is paused";
    },
    {
      code: 6005;
      name: "notTradable";
      msg: "Market is not tradable";
    },
    {
      code: 6006;
      name: "marketFinalized";
      msg: "Market is already finalized";
    },
    {
      code: 6007;
      name: "marketNotFinalized";
      msg: "Market is not finalized";
    },
    {
      code: 6008;
      name: "tradeTooSmall";
      msg: "Trade below the minimum of 0.01";
    },
    {
      code: 6009;
      name: "sharesBelowMinimum";
      msg: "Shares out below minimum";
    },
    {
      code: 6010;
      name: "proceedsBelowMinimum";
      msg: "Proceeds below minimum";
    },
    {
      code: 6011;
      name: "insufficientShares";
      msg: "Insufficient shares";
    },
    {
      code: 6012;
      name: "qCap";
      msg: "Share count above the pool cap";
    },
    {
      code: 6013;
      name: "reserveLow";
      msg: "Seed reserve cannot cover this";
    },
    {
      code: 6014;
      name: "insolvent";
      msg: "Booked money exceeds the vault";
    },
    {
      code: 6015;
      name: "resolveNotDue";
      msg: "Resolve is not yet due";
    },
    {
      code: 6016;
      name: "invalidAttestation";
      msg: "Oracle attestation is invalid";
    },
    {
      code: 6017;
      name: "attestationStale";
      msg: "Oracle attestation is stale";
    },
    {
      code: 6018;
      name: "sessionMismatch";
      msg: "Session mismatch";
    },
    {
      code: 6019;
      name: "sessionExpired";
      msg: "Session expired";
    },
    {
      code: 6020;
      name: "sessionSpendExceeded";
      msg: "Session spend exceeded";
    },
    {
      code: 6021;
      name: "invalidVoidReason";
      msg: "Void reason not allowed for this caller";
    },
    {
      code: 6022;
      name: "forceVoidNotDue";
      msg: "Force void is not yet due";
    },
    {
      code: 6023;
      name: "positionsOpen";
      msg: "Market still has open positions to claim";
    },
    {
      code: 6024;
      name: "marketHeld";
      msg: "Market is held by the admin";
    },
    {
      code: 6025;
      name: "wrongResolutionMode";
      msg: "Wrong resolution mode for this instruction";
    },
    {
      code: 6026;
      name: "proposalLive";
      msg: "A proposal is live on this market";
    },
    {
      code: 6027;
      name: "proposalState";
      msg: "Proposal is not in the required state";
    },
    {
      code: 6028;
      name: "challengeClosed";
      msg: "Challenge window has closed";
    },
    {
      code: 6029;
      name: "challengeOpen";
      msg: "Challenge window is still open";
    },
    {
      code: 6030;
      name: "disputeStakeTooLow";
      msg: "Position stake too low to dispute";
    },
    {
      code: 6031;
      name: "disputeNotExpired";
      msg: "Dispute timeout has not passed";
    },
    {
      code: 6032;
      name: "invalidDecision";
      msg: "Invalid decision";
    },
    {
      code: 6033;
      name: "exitNotDue";
      msg: "Exit order trigger not reached";
    },
  ];
  types: [
    {
      name: "claimed";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "payout";
            type: "u64";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "sharesRedeemed";
            type: "u64";
          },
          {
            name: "costBasis";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "config";
      docs: [
        'PDA [b"config"]: authorities, the vaults, the fee split, the seed and the',
        "optimistic resolution settings. It is also the token authority of the",
        "collateral vault, the seed reserve and every bond escrow.",
      ];
      type: {
        kind: "struct";
        fields: [
          {
            name: "admin";
            type: "pubkey";
          },
          {
            name: "keeperAuthority";
            type: "pubkey";
          },
          {
            name: "oraclePubkey";
            type: "pubkey";
          },
          {
            name: "usdcMint";
            type: "pubkey";
          },
          {
            name: "treasuryUsdc";
            type: "pubkey";
          },
          {
            name: "collateralVault";
            type: "pubkey";
          },
          {
            name: "seedReserve";
            type: "pubkey";
          },
          {
            name: "totalBooked";
            type: "u64";
          },
          {
            name: "reserveTarget";
            type: "u64";
          },
          {
            name: "seedSharesPerOutcome";
            type: "u64";
          },
          {
            name: "seedMin";
            type: "u64";
          },
          {
            name: "seedMax";
            type: "u64";
          },
          {
            name: "proposalBond";
            type: "u64";
          },
          {
            name: "maxStalenessSecs";
            type: "i64";
          },
          {
            name: "forceVoidTimeoutSecs";
            type: "i64";
          },
          {
            name: "challengeWindowSecs";
            type: "i64";
          },
          {
            name: "disputeTimeoutSecs";
            type: "i64";
          },
          {
            name: "tradingFeeBps";
            type: "u16";
          },
          {
            name: "feePlatformBps";
            type: "u16";
          },
          {
            name: "feePoolBps";
            type: "u16";
          },
          {
            name: "feeCreatorBps";
            type: "u16";
          },
          {
            name: "bondPotBps";
            type: "u16";
          },
          {
            name: "paused";
            type: "bool";
          },
          {
            name: "bump";
            type: "u8";
          },
          {
            name: "padding";
            type: {
              array: ["u8", 64];
            };
          },
        ];
      };
    },
    {
      name: "configParams";
      docs: ["The settable Config values (init and update share them)."];
      type: {
        kind: "struct";
        fields: [
          {
            name: "keeperAuthority";
            type: "pubkey";
          },
          {
            name: "oraclePubkey";
            type: "pubkey";
          },
          {
            name: "tradingFeeBps";
            type: "u16";
          },
          {
            name: "feePlatformBps";
            type: "u16";
          },
          {
            name: "feePoolBps";
            type: "u16";
          },
          {
            name: "feeCreatorBps";
            type: "u16";
          },
          {
            name: "seedSharesPerOutcome";
            type: "u64";
          },
          {
            name: "seedMin";
            type: "u64";
          },
          {
            name: "seedMax";
            type: "u64";
          },
          {
            name: "reserveTarget";
            type: "u64";
          },
          {
            name: "proposalBond";
            type: "u64";
          },
          {
            name: "bondPotBps";
            type: "u16";
          },
          {
            name: "maxStalenessSecs";
            type: "i64";
          },
          {
            name: "forceVoidTimeoutSecs";
            type: "i64";
          },
          {
            name: "challengeWindowSecs";
            type: "i64";
          },
          {
            name: "disputeTimeoutSecs";
            type: "i64";
          },
          {
            name: "paused";
            type: "bool";
          },
        ];
      };
    },
    {
      name: "disputeDecided";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "proposal";
            type: "pubkey";
          },
          {
            name: "round";
            type: "u32";
          },
          {
            name: "decision";
            type: "u8";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "toDisputer";
            type: "u64";
          },
          {
            name: "toReserve";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "disputeExpired";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "proposal";
            type: "pubkey";
          },
          {
            name: "round";
            type: "u32";
          },
          {
            name: "toDisputer";
            type: "u64";
          },
          {
            name: "toReserve";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "exitOrder";
      docs: [
        'PDA [b"exit_order", market, owner, [outcome, direction]] (spec 0019 AC-32): sell',
        "up to `shares` of `outcome` once the pool's chance of it reaches `trigger_bps`",
        "(at or above for direction 0, at or below for 1), for at least `min_payout`.",
        "Anyone may execute it when due; it closes to the owner when executed or cancelled.",
      ];
      type: {
        kind: "struct";
        fields: [
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "direction";
            type: "u8";
          },
          {
            name: "triggerBps";
            type: "u16";
          },
          {
            name: "shares";
            type: "u64";
          },
          {
            name: "minPayout";
            type: "u64";
          },
          {
            name: "createdTs";
            type: "i64";
          },
          {
            name: "bump";
            type: "u8";
          },
          {
            name: "padding";
            type: {
              array: ["u8", 32];
            };
          },
        ];
      };
    },
    {
      name: "exitOrderCancelled";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "direction";
            type: "u8";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "exitOrderExecuted";
      docs: ["An exit order sold; the sale itself is the `Traded` (kind 1) before it."];
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "direction";
            type: "u8";
          },
          {
            name: "triggerBps";
            type: "u16";
          },
          {
            name: "chanceBps";
            type: "u16";
          },
          {
            name: "shares";
            type: "u64";
          },
          {
            name: "payout";
            type: "u64";
          },
          {
            name: "cranker";
            type: "pubkey";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "exitOrderPlaced";
      docs: ["An exit order placed or replaced (spec 0019 AC-32)."];
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "direction";
            type: "u8";
          },
          {
            name: "triggerBps";
            type: "u16";
          },
          {
            name: "shares";
            type: "u64";
          },
          {
            name: "minPayout";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "market";
      docs: [
        'PDA [b"market", market_id LE]. One parimutuel pool over 2..8 outcomes:',
        "`q[0..outcome_count]` holds each outcome's shares, the seed's `seed_shares`",
        "included. The settlement fields are fixed at finalization.",
      ];
      type: {
        kind: "struct";
        fields: [
          {
            name: "marketId";
            type: "u64";
          },
          {
            name: "status";
            type: "u8";
          },
          {
            name: "holdKind";
            type: "u8";
          },
          {
            name: "outcomeCount";
            type: "u8";
          },
          {
            name: "winningOutcome";
            type: "u8";
          },
          {
            name: "resolutionMode";
            type: "u8";
          },
          {
            name: "proposalLive";
            type: "bool";
          },
          {
            name: "voidReason";
            type: "u8";
          },
          {
            name: "payoutMode";
            type: "u8";
          },
          {
            name: "bump";
            type: "u8";
          },
          {
            name: "proposalRound";
            type: "u32";
          },
          {
            name: "openPositions";
            type: "u32";
          },
          {
            name: "q";
            type: {
              array: ["u64", 8];
            };
          },
          {
            name: "seedShares";
            type: "u64";
          },
          {
            name: "seedCost";
            type: "u64";
          },
          {
            name: "poolAmount";
            type: "u64";
          },
          {
            name: "bonusAmount";
            type: "u64";
          },
          {
            name: "costBasisTotal";
            type: "u64";
          },
          {
            name: "paidOut";
            type: "u64";
          },
          {
            name: "winPot";
            type: "u64";
          },
          {
            name: "winDivisor";
            type: "u64";
          },
          {
            name: "refundPot";
            type: "u64";
          },
          {
            name: "refundDivisor";
            type: "u64";
          },
          {
            name: "seedDue";
            type: "u64";
          },
          {
            name: "resolveAt";
            type: "i64";
          },
          {
            name: "tradingClosesAt";
            type: "i64";
          },
          {
            name: "openedTs";
            type: "i64";
          },
          {
            name: "finalizedTs";
            type: "i64";
          },
          {
            name: "observedValue";
            type: "i64";
          },
          {
            name: "observedAt";
            type: "i64";
          },
          {
            name: "bindingHash";
            type: {
              array: ["u8", 32];
            };
          },
          {
            name: "latitudeE6";
            type: "i32";
          },
          {
            name: "longitudeE6";
            type: "i32";
          },
          {
            name: "creator";
            type: "pubkey";
          },
          {
            name: "padding";
            type: {
              array: ["u8", 64];
            };
          },
        ];
      };
    },
    {
      name: "marketClosed";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "marketId";
            type: "u64";
          },
          {
            name: "dust";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "marketOpened";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "marketId";
            type: "u64";
          },
          {
            name: "outcomeCount";
            type: "u8";
          },
          {
            name: "resolutionMode";
            type: "u8";
          },
          {
            name: "seedShares";
            type: "u64";
          },
          {
            name: "seedCost";
            type: "u64";
          },
          {
            name: "resolveAt";
            type: "i64";
          },
          {
            name: "tradingClosesAt";
            type: "i64";
          },
          {
            name: "creator";
            type: "pubkey";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "marketResolved";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "winningOutcome";
            type: "u8";
          },
          {
            name: "observedValue";
            type: "i64";
          },
          {
            name: "path";
            type: "u8";
          },
          {
            name: "pot";
            type: "u64";
          },
          {
            name: "payoutMode";
            type: "u8";
          },
          {
            name: "winPot";
            type: "u64";
          },
          {
            name: "winDivisor";
            type: "u64";
          },
          {
            name: "refundPot";
            type: "u64";
          },
          {
            name: "refundDivisor";
            type: "u64";
          },
          {
            name: "seedDue";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "marketStatusChanged";
      docs: [
        "Status or hold changed without a finalization: a halt, a reopening, an early",
        "proposal's suspension, or a rejected proposal's return to trading.",
      ];
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "status";
            type: "u8";
          },
          {
            name: "holdKind";
            type: "u8";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "marketVoided";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "reason";
            type: "u8";
          },
          {
            name: "pot";
            type: "u64";
          },
          {
            name: "refundPot";
            type: "u64";
          },
          {
            name: "refundDivisor";
            type: "u64";
          },
          {
            name: "seedDue";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "openMarketParams";
      type: {
        kind: "struct";
        fields: [
          {
            name: "marketId";
            type: "u64";
          },
          {
            name: "outcomeCount";
            docs: ["Number of outcomes, 2..=8 (spec 0018 AC-9)."];
            type: "u8";
          },
          {
            name: "seedShares";
            docs: [
              "Start share per outcome; 0 takes `Config.seed_shares_per_outcome`, else it",
              "must lie within `[Config.seed_min, Config.seed_max]`.",
            ];
            type: "u64";
          },
          {
            name: "resolveAt";
            type: "i64";
          },
          {
            name: "tradingClosesAt";
            type: "i64";
          },
          {
            name: "bindingHash";
            type: {
              array: ["u8", 32];
            };
          },
          {
            name: "latitudeE6";
            type: "i32";
          },
          {
            name: "longitudeE6";
            type: "i32";
          },
          {
            name: "creator";
            docs: ["The market creator; Pubkey::default() means AI / no creator (spec 0011)."];
            type: "pubkey";
          },
          {
            name: "resolutionMode";
            docs: ["0 direct (attested resolve), 1 optimistic (proposal and dispute)."];
            type: "u8";
          },
        ];
      };
    },
    {
      name: "position";
      docs: [
        'PDA [b"position", market, owner]. Per outcome shares and cost basis; lives until claim.',
      ];
      type: {
        kind: "struct";
        fields: [
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "shares";
            type: {
              array: ["u64", 8];
            };
          },
          {
            name: "costBasis";
            type: {
              array: ["u64", 8];
            };
          },
          {
            name: "rentPayer";
            type: "pubkey";
          },
          {
            name: "bump";
            type: "u8";
          },
          {
            name: "padding";
            type: {
              array: ["u8", 32];
            };
          },
        ];
      };
    },
    {
      name: "proposal";
      docs: [
        'PDA [b"proposal", market, round LE] (spec 0017 AC-13). Lives while the proposal',
        "is live; it closes to the proposer when it settles (finalize, decision, expiry).",
      ];
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "round";
            type: "u32";
          },
          {
            name: "proposer";
            type: "pubkey";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "status";
            type: "u8";
          },
          {
            name: "isEarly";
            type: "bool";
          },
          {
            name: "bump";
            type: "u8";
          },
          {
            name: "observedValue";
            type: "i64";
          },
          {
            name: "evidenceHash";
            type: {
              array: ["u8", 32];
            };
          },
          {
            name: "bond";
            type: "u64";
          },
          {
            name: "proposedAt";
            type: "i64";
          },
          {
            name: "challengeEndsAt";
            type: "i64";
          },
          {
            name: "disputer";
            type: "pubkey";
          },
          {
            name: "disputeBond";
            type: "u64";
          },
          {
            name: "reasonHash";
            type: {
              array: ["u8", 32];
            };
          },
          {
            name: "disputedAt";
            type: "i64";
          },
          {
            name: "padding";
            type: {
              array: ["u8", 32];
            };
          },
        ];
      };
    },
    {
      name: "proposalCreated";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "proposal";
            type: "pubkey";
          },
          {
            name: "round";
            type: "u32";
          },
          {
            name: "proposer";
            type: "pubkey";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "observedValue";
            type: "i64";
          },
          {
            name: "evidenceHash";
            type: {
              array: ["u8", 32];
            };
          },
          {
            name: "bond";
            type: "u64";
          },
          {
            name: "isEarly";
            type: "bool";
          },
          {
            name: "proposedAt";
            type: "i64";
          },
          {
            name: "challengeEndsAt";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "proposalDisputed";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "proposal";
            type: "pubkey";
          },
          {
            name: "round";
            type: "u32";
          },
          {
            name: "disputer";
            type: "pubkey";
          },
          {
            name: "bond";
            type: "u64";
          },
          {
            name: "reasonHash";
            type: {
              array: ["u8", 32];
            };
          },
          {
            name: "disputedAt";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "proposalFinalized";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "proposal";
            type: "pubkey";
          },
          {
            name: "round";
            type: "u32";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "bondReturned";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "reserveFunded";
      type: {
        kind: "struct";
        fields: [
          {
            name: "funder";
            type: "pubkey";
          },
          {
            name: "amount";
            type: "u64";
          },
          {
            name: "balanceAfter";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "session";
      docs: [
        'PDA [b"session", owner, session_key]: a browser key that signs buy and sell without a popup.',
      ];
      type: {
        kind: "struct";
        fields: [
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "sessionKey";
            type: "pubkey";
          },
          {
            name: "expiresTs";
            type: "i64";
          },
          {
            name: "maxSpendUsd";
            type: "u64";
          },
          {
            name: "spentUsd";
            type: "u64";
          },
          {
            name: "bump";
            type: "u8";
          },
          {
            name: "padding";
            type: {
              array: ["u8", 32];
            };
          },
        ];
      };
    },
    {
      name: "sessionCreated";
      type: {
        kind: "struct";
        fields: [
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "sessionKey";
            type: "pubkey";
          },
          {
            name: "expiresTs";
            type: "i64";
          },
          {
            name: "maxSpendUsd";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "sessionRevoked";
      type: {
        kind: "struct";
        fields: [
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "sessionKey";
            type: "pubkey";
          },
          {
            name: "spentUsd";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
    {
      name: "traded";
      type: {
        kind: "struct";
        fields: [
          {
            name: "market";
            type: "pubkey";
          },
          {
            name: "owner";
            type: "pubkey";
          },
          {
            name: "outcome";
            type: "u8";
          },
          {
            name: "kind";
            type: "u8";
          },
          {
            name: "shares";
            type: "u64";
          },
          {
            name: "amount";
            type: "u64";
          },
          {
            name: "priceBps";
            type: "u16";
          },
          {
            name: "fee";
            type: "u64";
          },
          {
            name: "poolFee";
            type: "u64";
          },
          {
            name: "creatorFee";
            type: "u64";
          },
          {
            name: "reserveFee";
            type: "u64";
          },
          {
            name: "treasuryFee";
            type: "u64";
          },
          {
            name: "costBasisRemoved";
            type: "u64";
          },
          {
            name: "pricesBpsAfter";
            type: {
              array: ["u16", 8];
            };
          },
          {
            name: "qAfter";
            type: {
              array: ["u64", 8];
            };
          },
          {
            name: "poolAmountAfter";
            type: "u64";
          },
          {
            name: "bonusAmountAfter";
            type: "u64";
          },
          {
            name: "sharesAfter";
            type: "u64";
          },
          {
            name: "costBasisAfter";
            type: "u64";
          },
          {
            name: "timestamp";
            type: "i64";
          },
        ];
      };
    },
  ];
};
