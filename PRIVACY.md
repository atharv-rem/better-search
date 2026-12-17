# Better Search privacy policy

Last updated: 16 December 2026

Better Search is a file search for Windows, made by Atharv Remeshan. It works on your computer. There is no Better Search account, no analytics and no advertising, and the developer receives nothing from the app. You can sign in with your own ChatGPT account to use your ChatGPT plan for AI answers; that account is with OpenAI, and nothing about it is sent to the developer.

## What the app keeps on your computer

| What | Where | Why |
|---|---|---|
| An index of file and folder names, sizes and modified times for your NTFS drives (not file contents) | `%LOCALAPPDATA%\better-search\index.db` | So searches never scan your disk |
| How often and when you open results | In the same index | To rank files you open often higher |
| For each drive, a bookmark of how far through Windows' NTFS change journal the index is current (a number, not a list of files) | In the same index | So changes made while the app was closed are found at the next start |
| The text in your images, if you turn on "Index text in images" (read by Windows' own text recognition, on this computer) | `images.db` next to the index | So content searches find screenshots and photos by their words. Off unless you turn it on; Settings can delete it |
| Your settings (shortcut, excluded drives and folders, search options) | The app's data folder | To remember your choices |
| What you copy (text, and the paths of files copied in Explorer), if "Clipboard history" is on, which it is unless you turn it off. Anything the copying app marks as private, as password managers do, is skipped | `clipboard.db` next to the index, each clip encrypted so only your Windows account can read it | So you can find and paste it again from the Clipboard pill. The 1,000 most recently copied are kept, plus any you pin. Settings can clear it; turning it off deletes it, pinned clips too |
| Your recent searches | `recent.json` in the app's data folder | Listed under the empty search box. Turn this off in Settings and nothing is kept; the list can be cleared there too |
| Web search and AI API keys you add, including the OpenRouter key made when you sign in with OpenRouter | Windows Credential Manager | So web search and AI answers can sign in to the provider you chose |
| If you sign in with ChatGPT: your ChatGPT account's name and email address, the sign-in tokens OpenAI issues, and a random ID for this installation | `chatgpt.dat` in the app's data folder, encrypted so only your Windows account can read it | To answer questions with your ChatGPT plan without signing in each time. Signing out deletes the tokens; the name, email address and ID are kept so you can sign in again |
| Web search usage counts | `usage.json` in the app's data folder | To show your remaining credits |
| A log file of warnings and errors | The app's log folder (Settings can open it) | To diagnose problems. It records app events, not your searches. Entries older than 10 days are removed when the app starts |

Searching inside files (`\` in the search bar) asks Windows Search, the index Windows already keeps of your files' contents, which files contain your words. Better Search doesn't read or store file contents for this; the search stays on your computer between the app and Windows.

All of this stays on your computer. Uninstalling Better Search removes it when you tick "Delete the application data" in the uninstaller; the API keys and the ChatGPT sign-in are removed at the same time.

## Administrator access

Reading each drive's file list directly needs administrator rights. Better Search asks Windows for them (the UAC prompt) when it builds the index, and only a short-lived indexing program runs with them. It reads file and folder names, not what is inside your files. If you decline, the app still starts but can't index your drives.

Keeping the index current doesn't need administrator rights. The file watcher reads each drive's change journal, Windows' own record of which files were created, changed, renamed or deleted, through a permission Windows gives every user. Like the indexer, it reads names, not contents.

## What leaves your computer

Only when you use web search or ask AI, and only as follows:

- **Web search with an API key.** If you add a key for Exa, Firecrawl, TinyFish or Context.dev, the text you type is sent to that provider, with your key, to fetch results. It is not sent to anyone else, and nothing is sent until you add a key. The provider's own privacy policy applies to what it receives.
- **Asking AI.** When you press Enter on a question (in Ask AI, under the search bar), it is sent to the AI you chose in Settings (Google AI Studio, Groq, OpenRouter, GitHub Models, OpenAI, Claude, DeepSeek or Perplexity) with your key, or to OpenAI with your ChatGPT sign-in. If "Read the web first" is on, the question is also searched with your web search provider, and those results go to the AI with it. Nothing is sent until you choose an AI and press Enter. Some providers' free tiers may use what you send to train their models; their own privacy policies apply. Ollama and LM Studio run on your computer, so questions to them don't leave it.
- **Sign in with ChatGPT.** If you choose "Continue with ChatGPT", your browser opens OpenAI's sign-in page, and OpenAI shares your name, email address and profile picture with the app (the picture isn't used or kept). Better Search can't see your ChatGPT conversations or memories, and receives no API key. When you then ask a question, it is sent to OpenAI with your sign-in, and the usage counts towards your ChatGPT plan. If you attach files to the question (PDFs, images or text files you pick), their contents are sent with it; Better Search asks OpenAI not to keep them (`store: false`), so asking again sends them again. You can review and limit that usage, or disconnect Better Search, in ChatGPT's settings at https://chatgpt.com/settings/usage. Signing out in Better Search also asks OpenAI to end the sign-in. OpenAI's own privacy policy applies to what it receives.
- **Sign in with OpenRouter.** If you choose "Sign in with OpenRouter", your browser opens OpenRouter's page, where you approve a new API key for Better Search on your OpenRouter account (and can set its credit limit and expiry). OpenRouter sends only that key back to the app, which saves it like a key you paste: no name, email address or other account details. Questions you then send to OpenRouter use your OpenRouter credits. Removing the key in Settings deletes it from this computer; the key itself stays on your OpenRouter account until you delete it there (Settings links to it).
- **Result icons.** To show a site's icon beside a web result, the app asks that site directly for its favicon. The site can see your IP address, as with any request.
- **Search in your browser.** Choosing Google, Bing, DuckDuckGo, Brave Search, Google AI Mode, ChatGPT, Claude, Perplexity or your own address opens that search in your default browser. Better Search sends nothing itself.
- **Updates.** The Microsoft Store delivers updates. The app doesn't contact any server to check for them.

You can remove an API key, or sign out of ChatGPT, in Settings at any time, which stops sending queries to that provider.

## Children

Better Search isn't directed at children and doesn't knowingly collect anything from them.

## Changes

If the app starts to handle personal information differently, this policy will be updated first, and the date above will change.

## Contact

Atharv Remeshan, atharv.rem@gmail.com. Or open an issue at https://github.com/atharv-rem/better-search/issues.
