# Wallet coverage pilot (2027-01-02)
The owner approved this polling-only configuration. The existing enabled bit remains the historical participation membership; reserve is NOT scheduled and newly delivered webhook observations outside active tiers are ignored. No scoring changes, no wallet grades, no sell/P&L-based selection, no historical token/lock changes.
 
- Primary: every existing poll cycle, larger 500-signature pages once initialized.
- Secondary: 15-minute cadence, 250-signature pages; a pinned incomplete page continues on subsequent cycles.
- Reserve: no routine polling. Keep addresses, labels, prior buys and pending parse jobs. Reactivate explicitly by setting poll_tier to primary or secondary (consider the retained cursor and a deliberate catch-up budget).
- Every page is stored with its raw event and durable parse job before advancing the cursor. A full page saves the pinned head and before cursor; malformed pages and rate limits retain the prior checkpoint. No provider call expansion; one page per due wallet per invocation, within the existing lease/deadline. New primary parse jobs take precedence over fresh secondary jobs; older-work fair lane remains in place.
- PR #138's retired-rank recovery lane and source-wallet holding provenance are unchanged.
- 72-hour prospective comparison. Measure new source coverage, poll page continuations, actual parse delay and queue size, locks and alerts. Do not automatically change confidence floors or wallet membership.

| Tier | Label | Address |
| --- | --- | --- |
| primary | BIGWARZ | FRT8YuLJ9q8PPX2o4RUiJ9hWL427hNmMJ2M6JdgGgzwK |
| primary | Detective | 6qudAN2kV8mtCcYJxb5QQ6Vr15itdHHdeVbYm99NKMhy |
| primary | Main | DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge |
| primary | Mr.DQ | AJofLRzr9Hj6P86u2pQuxhLM12ZaMupRtxMDmyAJ18KN |
| primary | Seed sniper | STorreSu8X6yPLmiEScNHSGDinqV7j84hWjmvH9SPwk |
| primary | Warren Ruffett | CSnjcBQtWkoZMsCrwXmJamG4FtL1MvhDQzfMnUH3sDcm |
| primary | YbzyKOL | AYHoGxsLVQaJobtGGxa8sRYQtfnj79t8eB6XdLRr6CFG |
| primary | vsm | BmqMU1i8wnWW3qZQybYiGjWHzHoJWYVnULX8xGkvR19W |
| secondary | Chairman | Be24Gbf5KisDk1LcWWZsBn8dvB816By7YzYF5zWZnRR6 |
| secondary | Clive | EwDxFbpLu8aUQ1fAvB9mCfyNfj565pdoVpZRmK843hzn |
| secondary | Hako | 2JptG7VJTuohCNrEE2iVT43UtjTNqRTVMsgNs8xeotbC |
| secondary | Kevsznx | BTf4A2exGK9BCVDNzy65b9dUzXgMqB4weVkvTMFQsadd |
| secondary | Maverick | DKfDdLy9JYA2gpoSmxzPmmT57FmTe6uzTmpEk6hyjPhR |
| secondary | PumpFun711 | AoGefnxF5CbZvbd2cvxv4Ex1E5j86dqEjehazRuMcMFe |
| secondary | Sasori | rmhFWcd6HJ8VuD5WdQmUfEAohhUXkaSACydpXGZmj2k |
| secondary | asdfghdev | 69aiAKU3uJMxMLRkUEGFNt6nQ43PiVimE4ZbErJ7VSM1 |
| secondary | croakie 🐸⚔️ | 7fEXteaTtmX1uR8fpChEXsevM4icH5vq8LNL9dzDupX2 |
| secondary | edward | C4Svaa7djC8d3CVxaohrsedccaKqimNoJrWe9iNPdix5 |
| secondary | fence | 533rEGRfRCBEdYLMufRUs1aDXRkFppeDmdrEc77Dhfqs |
| secondary | vgd | GgbCFRHHAPv5i1fqt1D1buf8FPNA31oKrkZvXDyZymsT |

Activation is a separate guarded production transaction after the additive schema migration, using the exact addresses above. All other previously enabled rows become reserve. Previously disabled rows are unchanged. To revert scheduling only: set poll_tier='primary' for previously enabled reserve/secondary rows; use the retained cursor deliberately, and do not enqueue an unbounded historical catch-up. Never delete wallet history.

