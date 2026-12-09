# pumpfun-settled-launch-rider

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/kerry2803/pumpfun-settled-launch-rider/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/kerry2803/pumpfun-settled-launch-rider/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for pump.fun bonding curves. It buys a coin once it is 2-10 slots old, only when the creator's own buy in the create slot was at most 1.5 SOL and the curve already holds at least 1 SOL of real reserve, then takes a small quick profit (+8%) with a wide stop (-20%), a 40-slot hold limit, and a trailing stop. Paper money only; no real funds are traded.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/replay/v2` on stdin/stdout through the vendored SDK shim (`vendor/makefun-bot.ts`, a byte-identical copy of the kit's `sdk/ts/makefun-bot.ts`). It needs no dependencies and no network. Run it with Node 22.18 or later.

## Strategy in brief

- **Entry:** age 2-10 slots after creation, real reserve 1-1000 SOL, creator's create-slot buy between 0 and 1.5 SOL, no single buyer over 80% of early buy volume. Buy size is capped at 1% of the real reserve (up to 0.5 SOL), so every buy is at least 0.01 SOL.
- **Exit:** take profit +8%, stop loss -20%, trailing stop (arms at +5%, trails 10%), 40-slot maximum hold.
- **Deterministic:** a pure function of the batches it is fed. No clock, no randomness, no I/O, so two runs on the same data produce identical orders.

## Local results (dev window)

- `grade-local --driver process`: net PnL **+0.597 SOL**, 286 fills over 143 coins, max drawdown 2.5%, 90% interval +0.004 to +1.187 SOL. All 143 round trips counted (each buy at least 0.01 SOL), so the 20-coin minimum bar is met with margin. Net PnL without the 3 best coins is still +0.249 SOL, and at 2x fees it is still +0.243 SOL. Two runs reproduce byte-identically (deterministic).

---

<sub>Entered on [make.fun](https://make.fun/?ref=kerry&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
