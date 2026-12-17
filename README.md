# MemeScanner

A Windows desktop app that researches Solana memecoins and explains a BUY, SELL, HOLD or AVOID recommendation.
It only simulates trades. There is no code that can sign a transaction or read a wallet key.

## Install

Run `release/MemeScanner Setup.exe`. Nothing else is needed. The installer adds desktop and Start menu shortcuts and an uninstaller.

The installer is not code-signed, so Windows SmartScreen may show "Windows protected your PC" on first launch.
A code-signing certificate removes that warning.

User data lives in `%APPDATA%\memescanner` (database, encrypted keys, logs) and survives an uninstall.

## Develop

```
npm install
npm start            # build and run
npm test             # unit tests, no network
npm run test:live    # one real scan against the live APIs
npm run dist         # typecheck, test, build, create the installer
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md): processes, modules, security, how to replace a provider or add a language
- [Recommendations](docs/RECOMMENDATIONS.md): how a decision is made and what "confidence" means
- [Data sources](docs/DATA-SOURCES.md): what is used, limits, known gaps
