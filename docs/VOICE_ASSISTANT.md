# Karma assistant

Karma runs recognized commands locally by default. Type or tap the microphone in Assistant. Say “help” for examples. Commands read the signed-in account’s local snapshot. Task changes use the same durable queue as the task editor and sync when connectivity returns. Ask “Where should I start?”, then say “Move it” and answer “Tomorrow,” or ask “What’s on my agenda today?” followed by “What about tomorrow?”

Ask for today’s tasks, tomorrow’s tasks, overdue tasks, the backlog, the next task, or level progress. Add tasks and daily habits, move tasks between today and tomorrow, rename them, set priority, or log and undo one completion. Delete requires on-screen confirmation bound to the task version for five minutes. If a title is incomplete or matches multiple tasks, Karma asks you to choose and checks the task again before applying the change. On the compact dashboard the assistant can also open a tab, choose any of the 21 appearance themes, and start a focus session.

## Voice input

Android uses the system on-device English recognizer when available on Android 12 or later. Spoken replies use an installed offline English voice. With **Listen for follow-ups after spoken replies** enabled, Karma follows a completed spoken reply with up to four more listening turns. Leaving Assistant, stopping speech, silence, or an approval request can end the conversation. Web uses the browser’s speech recognition and synthesis, which can depend on the browser’s network service. [Android SpeechRecognizer](https://developer.android.com/reference/android/speech/SpeechRecognizer)

## Background wake phrase on Android

Open **Assistant → Hey Karma → Start background listening** while Karma is visible. Allow microphone access and notification delivery. First use downloads the 41 MB Vosk English model and checks its SHA-256. The listener detects the wake phrase locally and keeps a visible notification with **Stop**. Say “Hey Karma,” then tap the new notification to open Assistant and speak. Background audio is used to detect the phrase. Transcription and task actions start in the opened Assistant. Listening ends when the phrase is detected, after 30 minutes, or when you stop it. [Vosk models](https://alphacephei.com/vosk/models) · [Android microphone service requirements](https://developer.android.com/develop/background-work/services/fgs/service-types#microphone)

## Optional online AI

In Assistant, open **OpenRouter settings**, paste an OpenRouter model ID such as `nvidia/nemotron-3.5-lightning:free`, enter your OpenRouter key, and save. Use a model that supports tool calling. For free inference use a `:free` variant or `openrouter/free`. Paid models can use your OpenRouter credits. The connection follows your signed-in account across web and Android. A personal connection takes precedence over the deployment default. Leave the key field blank when changing models to reuse your saved key. Replace or remove the key from the same panel. Karma verifies a new key with OpenRouter and stores encrypted credentials server-side. Rotating the deployment’s `NEXTAUTH_SECRET` requires users to reconnect their keys.

Operators upgrading an existing deployment must apply the `20261203000000_assistant_connection` migration with `npx prisma migrate deploy`. Credential storage uses the existing server-only `NEXTAUTH_SECRET`.

Enable **Use online AI for other requests** in the dock to send unmatched requests to the authenticated assistant API. The assistant accepts prompts up to 5,000 characters. Online AI receives the current prompt, up to three previous chat messages, and the relevant scene. OpenAI Chat Completions and Gemini GenerateContent return tool calls through their native function protocols. The server validates names and arguments and executes allowed operations through the same task services used by sync. Provider failures leave the existing results visible.

Paste timetable text into Assistant with the dates or weekdays, time ranges, and optional venues. VTOP Vellore registration text can use the built-in Vellore slot grid. For another slot-based schedule, include its grid. Specify Dump, Today, or Habits and any per-subject priorities. Review the preview and select **Approve changes** to save the batch.

The assistant reads the selected task, task and progression context, up to 30 days of productivity history, and account Fam memberships. It can create and complete tasks. Edits, deletions, undo and schedule application return proposals. The user sees the exact proposed changes in the dock. Approval uses a separate account-bound endpoint. The stored action expires after five minutes, checks entity versions and commits the approved operations and consumption together.

Schedule previews use the availability window selected in the dock, known task commitments, duration, deadline, tier and breaks. Applying a plan checks for overlaps again and rejects changed tasks. The planner currently covers a selected day and has no calendar integration or formal task dependency model.

For a free deployment default, create an API key and set the server's `AI_PROVIDER=openrouter` and `AI_API_KEY` in the deployment environment. Redeploy to enable the assistant. The deployment default uses `openrouter/free` and ignores `AI_MODEL`. A single turn can consume multiple provider requests while calling tools. [OpenRouter API Keys](https://openrouter.ai/settings/keys), [Free Models Router](https://openrouter.ai/openrouter/free), [OpenRouter limits](https://openrouter.ai/docs/api_reference/limits)

The OpenAI and Gemini adapters accept an optional `AI_MODEL`. Without provider configuration, the dock explains that online AI is unavailable. The automated suite uses controlled provider responses. [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling), [Gemini function calling](https://aistudio.google.com/docs/function-calling)
