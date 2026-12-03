# Contributing

Thanks for helping. A few notes so changes land smoothly.

## Reporting bugs

Use **Settings › Report a bug** in the configurator: it opens a GitHub issue with the
configurator, firmware and browser versions filled in. Attach a log (`.bin` / `.prslog`) or a
screenshot when it helps. One problem per issue.

## Asking for a board

**Request a board** in the configurator, or the board request issue form. Say whether you
have the board and can test a beta build: requests with a tester go first.

## Pull requests

- Every pull request is built and tested automatically (firmware for every board, both
  radios, all tests). Make sure it passes locally first: see
  [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
- Add a line to `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for anything a user would
  notice, written for users ("Fixed log download stopping at 40%"), not for developers.
- Keep firmware and configurator in step: if the USB or radio protocol changes, update both
  sides, the docs, and the tests that check one against the other.
- Board ports: follow [docs/PORTING.md](docs/PORTING.md); keep each board in its own files.
- Comments explain why, not what. Match the style around your change.

## Safety

Changes to flight detection, arming or anything that switches outputs need a test in
`firmware/test/host` (simulated flights are cheap) and a note in the pull request about how
you tested on hardware.
