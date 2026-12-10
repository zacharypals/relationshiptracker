# Changelog

Versions use MAJOR.MINOR.PATCH. The app version lives in `package.json` (shown in the People header and under More → Account). The server version lives in `worker/src/index.js` (`WORKER_VERSION`).
- PATCH: fixes, wording, colors. No new features.
- MINOR: a new feature, backward compatible.
- MAJOR: a change that needs data migration or breaks older devices.
Bump the version in every commit that changes behavior, then add a line here.

## App 0.3.0 (server 0.2.0)
- Richer burnt-orange color scheme (light and dark).
- Version number shown in the People header; one source of truth (`package.json`).

## App 0.2.0 / server 0.2.0
- Assistant access: keys, connector, proposals approved on the Import screen.
- Edit people on the import review screen before saving.

## App 0.1.0 / server 0.1.0
- First version: people, photos, interaction log, flashcard review, groups, ChatGPT import, sync, nightly Drive backup.
