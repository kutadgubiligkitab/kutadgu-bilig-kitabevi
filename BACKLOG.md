# Backlog

Items known to be open. Each one says what fails, where, and why it is not fixed yet.

## Open

- **`npm run test:unit`: admin save guard test fails** ("save UI names the steps and does not retry a timed-out write"). It expects `if(saveInFlight)return` in `admin.js`, which is not there. It already fails on `main` before PR #367. CI does not run `test:unit`, so it does not block releases. Fix later: either restore the guard in `admin.js` (product code, needs review) or update the test if the guard moved.
