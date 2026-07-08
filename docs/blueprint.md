# NoteNotifier — Bot specification

**Archetype:** custom

**Voice:** warm and concise — write every user-facing message, button label, error, and empty state in this voice.

A Telegram bot that lets users create and view short text notes (up to 1000 chars) while notifying a single admin of each new submission. Features button-driven navigation, user-specific note storage, and minimal onboarding.

> This is the complete contract for the bot. Implement EVERY entry point, flow, feature, integration, and edge case below. The completeness review checks the bot against this document after each build pass.

## Primary audience

- individual users who need quick note-taking
- single admin for notifications

## Success criteria

- Admin receives notification for every user-submitted note
- Users can view their 10 most recent notes with timestamps

## Entry points

Every feature must be reachable from the bot's command/button surface (button-first; only /start and /help are slash commands).

- **/start** (command, actor: user, command: /start) — Open main menu with 'New note' and 'My notes' buttons
- **New note** (button, actor: user, callback: note:create) — Initiate note creation flow
  - inputs: text (1000 char limit)
  - outputs: confirmation message with buttons
- **My notes** (button, actor: user, callback: note:list) — Display user's recent notes (max 10) with timestamps

## Flows

### note_creation
_Trigger:_ button:note:create

1. Show 'Send your note' prompt
2. Receive text input
3. Store note with metadata
4. Send admin notification
5. Return to main menu

_Data touched:_ Entry, Admin notification

### note_listing
_Trigger:_ button:note:list

1. Fetch user's 10 most recent notes
2. Format list with timestamps
3. Display or show empty-state message

_Data touched:_ Entry

### admin_notification
_Trigger:_ Entry.create

1. Format notification with user info and note text
2. Send to admin chat ID

## Data entities

Durable data (must survive a restart) uses the toolkit's persistent store, never in-memory maps.

- **User** _(retention: persistent)_ — Telegram user metadata
  - fields: telegram_id, display_name
- **Entry** _(retention: persistent)_ — User-submitted note with metadata
  - fields: telegram_id, text (max 1000 chars), timestamp
- **Admin notification** _(retention: none)_ — Notification payload sent to admin
  - fields: user_display_name, note_text, timestamp

## Integrations

- **Telegram** (required) — Bot API messaging and admin notifications
Call external APIs against their real contract (correct endpoints, ids, params); credentials from env. Do not fake responses.

## Owner controls

- Configure admin Telegram chat ID
- Manage note retention policy (100 notes/user)

## Notifications

- Admin receives notification on new note submission

## Permissions & privacy

- User data (ID and display name) stored for note tracking
- Notes stored for up to 100 per user
- Admin chat ID must be explicitly configured by owner

## Edge cases

- User sends non-text input during note creation
- User has no notes to display
- Admin chat ID not configured

## Required tests

- End-to-end note submission flow with admin notification
- Note listing with pagination/empty state
- Character limit enforcement (1000 chars)

## Assumptions

- Admin is a single user account (not a group/channel)
- Storage limits (100 notes/user) are sufficient for use case
- Notifications are sent via direct Telegram message
