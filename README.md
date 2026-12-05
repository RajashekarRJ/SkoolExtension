# Skool One-Click Join

[![Unit tests](https://github.com/RajashekarRJ/SkoolExtension/actions/workflows/unit-tests.yml/badge.svg?branch=main)](https://github.com/RajashekarRJ/SkoolExtension/actions/workflows/unit-tests.yml)
[![Chrome posting tests](https://github.com/RajashekarRJ/SkoolExtension/actions/workflows/chrome-tests.yml/badge.svg?branch=main)](https://github.com/RajashekarRJ/SkoolExtension/actions/workflows/chrome-tests.yml)

The enabled extension runs your selected posting mode with your signed-in Skool account. No community-card click is required.

<img src="docs/side-panel.png" alt="Skool Companion side panel with both posting modes selected, continuous automation enabled, and the post draft form" width="420">

Version 2.5.1 keeps **Continuous automation always enabled**. The panel shows a checked, read-only switch, and an old disabled preference is repaired on load. Sign-in prompts and manual form/editor interactions now wait without switching automation off. A watchdog checks again automatically: it leaves sign-in pages, unrelated websites, and open manual editors alone, then resumes when the required step is finished. Browser startup and extension reload preserve this setting and the saved queue, cooldown, and duplicate protection. To stop all automation, disable the extension on the browser's Extensions page.

Version 2.5 saves durable run checkpoints, including the community, both queues, catalog page, draft, publication claim, and cooldown. Lost session state or a background-worker interruption restores that work in the same tab. Recoverable Skool redirects return to the current community. Interrupted free-join UI steps can reopen after a reload; unsubmitted drafts retry in place before a repeatedly failing community is skipped. Previously claimed membership submissions and posts are never blindly submitted again. Old page messages cannot stop a recovered attempt. Explicit Pause, closing the runner, leaving Skool, and required sign-in remain respected. Account email stays in session storage and is reacquired in the same tab when recovery needs it.

Version 2.4.1 fixes a filled draft stopping before Post. It recognizes Skool's plain category buttons, uses General when offered or the selected default otherwise, and proceeds when a single-category community omits the picker. A menu that stays visible after selection no longer causes endless reselection. The final page-context action explicitly clicks the enabled Post control, including buttons labeled through aria-label or submit-input value. Publication is still confirmed from the resulting feed/post, with duplicate protection retained.

Version 2.4 performs all work in **one Skool tab**. It reuses an existing Skool tab for discovery, both posting workflows, and hourly approval checks. A new tab is created only if no Skool tab exists when you start. Catalog page URLs and queues are retained while visiting communities. Due approval checks wait for an active join/post to finish, use the same tab, and restore its previous page. Visible manual editors and sign-in forms defer idle checks. Account-email lookup runs in that tab before joining and caches the result for the session; it never opens a settings tab beside the membership form. Side-panel links and normal community clicks also use the same tab. Known scanner/checker tabs from the older version are cleaned up when their saved ownership records are available; unrelated user tabs are kept.

Version 2.3 lets you check **both posting workflows** together. The runner alternates between a random new free community and a random joined community, keeping separate queues and discovery progress. If one source is empty or unavailable, it continues with the other and retries the empty source later. The 30–60 second break and per-draft duplicate protection apply across both workflows. Keep at least one workflow checked. Existing single-workflow preferences are preserved.

Version 2.2 checks pending membership requests **every hour** in a temporary background tab. Requests are saved beyond recent activity and browser restarts. The Membership approvals section shows the pending count and next check. Confirmed approval changes the activity to Joined and queues your enabled saved draft after the current task and its 30–60 second break. Checks continue while automation is paused; publishing waits for you to resume. Pending, sign-in-required, unavailable, and uncertain pages are retried hourly without resubmitting the join request. Chrome must be running and signed in to Skool; overdue checks resume when Chrome reopens, and sleep can delay alarms. Existing pending requests still in recent activity are migrated when this version loads.

Version 2.1 repairs interrupted runs. A persistent watchdog restores missing wakeups after background-worker suspension, resumes lost content runners with bounded page reloads, and moves past expired join/post attempts. Stalled Discovery pagination is retried and refreshed. Old page messages cannot interrupt a newer attempt. Ordinary clicks and scrolling keys no longer pause automation; taking over the membership form or post editor still pauses it. The panel displays the pause or recovery reason. Submission records continue to protect uncertain posts from automatic duplicates. Sign-in, the Pause switch, and closing the runner remain under your control.

Version 2.0 adds **Posting mode** in the side panel. The two checkbox choices can now be used individually or together:

- **Join a random new community → post** discovers free groups, chooses a random unvisited candidate, joins, and publishes the saved draft after membership is confirmed. Groups you already belong to are skipped in this mode.
- **Visit joined communities → post** reads your membership sidebar, chooses a random unvisited community, verifies you are still a member, and publishes without clicking Join or selecting a membership plan. Expired memberships and ordinary links are excluded. Existing memberships do not increase the new-join counter.

Changing the mode saves it immediately and switches automation to that mode. If a manual editor or sign-in is open, the change takes effect after that step is finished. The existing 30–60 second break is preserved. Each saved draft is submitted at most once per community; a genuinely different draft can be used on a later visit. Older submission records remain protected. A matching post by your account already visible in the feed is recognized without publishing it again. The final publish action runs in Skool's page context and explicitly clicks the enabled Post button after rechecking the draft. A filled editor alone is not counted as publication.

Version 1.9 waits a random 1–2 seconds before each automatic click, answer, and selection. The Membership pending popup is acknowledged with **Got it** before continuing. The 30–60 second break happens after publishing, before moving to another community. The extension now recognizes Skool's actual dropdown options, inline editor, initially disabled Post button, and span-based post titles. Communities requiring a higher membership level to post are reported and skipped. New loop-and-check icons are included at 16, 32, 48, and 128 pixels; the editable source is `extension/icons/icon.svg`, and `tools/build-icons.ps1` regenerates the PNGs.

Version 1.8 adds saved join answers and a post draft editor. Open **Answers to join questions** to customize the simple fallback answer, save question-and-answer matches, or supply your email if account lookup is unavailable. Existing answers are preserved; blank recognized text questions are filled, and unselected choices get a default.

In **Your post draft**, enter your exact draft and an optional title, leave **Publish this draft automatically** checked, and click **Save draft**. A blank title uses the draft's first line. The extension opens the community feed, fills the saved title and body, selects **General** or **General discussion** when available (otherwise the community's default category), and clicks Post. It then waits 30–60 seconds before the next community. Unsaved edits are not published.

Pending membership requests do not trigger posts. In the new-community mode, existing memberships do not trigger posts; choose the joined-community mode to publish there. Activity reports publication, skips, failures, and unconfirmed submissions. A persistent record is written before submitting, so a page reload or uncertain response cannot automatically publish the same draft twice in a community. If submission cannot be confirmed, check the community yourself before posting manually.

Version 1.7 waits a random 30–60 seconds after each confirmed join or successfully submitted membership request before continuing. The side panel shows the countdown. Pausing cancels the wakeup; resuming respects any remaining wait. The deadline survives background-worker suspension.

Version 1.6 starts Discovery automatically on installation, extension reload, and browser startup when enabled. It continues after both confirmed memberships and pending requests. After the visible list is exhausted, a background Discovery tab loads more free groups using Next. At the end of the catalog, it checks again periodically for new communities. It skips groups already attempted during the current run and rechecks each group's pricing.

**Continuous automation** stays on. Interacting with a join form or editor temporarily waits for you to finish; sign-in also waits and resumes automatically afterward. Closing the runner tab stops that run; use **Start selected mode** to open a new runner. Unavailable groups time out and the loop continues. Activity distinguishes joined groups from requests awaiting approval.

## Install in Chrome or Edge

1. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
2. Turn on **Developer mode**, click **Load unpacked**, and select the **extension** folder beside this README. It contains `manifest.json`.
3. Sign in to Skool. The extension reuses a Skool tab and starts the selected mode automatically. If you already installed a previous version, click **Reload** on its card on the Extensions page. If sign-in interrupts the run, it resumes automatically after sign-in is finished.

## Open the side panel

Skool Companion opens in Chrome's native side panel. Reload the extension after updating, then pin its blue loop-and-check icon using Chrome's Extensions menu. Click the icon to open the panel alongside Skool. Clicking a community card also opens it.

The panel shows progress, confirmed memberships, requests waiting for approval, and recent activity from this browser session. **Continuous automation** shows **Always on**. **Start selected mode** starts the selected workflow, including after closing a previous runner. Activity rows open their community.

Chrome controls the side panel's position and width. You can drag its divider to resize the split view.

Version 1.1.1 fixes “Extension context invalidated” after reloading the unpacked extension. Installing or updating it refreshes open Skool homepage and Discovery tabs. For the first update from an older version, refresh your Skool tab once after reloading the extension.

Version 1.1.2 also fixes the check for Skool's click handlers. This check now uses Chrome's scripting permission to read readiness in the page context.

Version 1.2.0 tracks the join through Skool's final response. The extension icon shows `...` while joining, `OK` after confirmed membership, and `WAIT` after a request is submitted for admin approval. In version 1.4, the runner tab moves to the next queued group after success. Previous results remain in the side panel's activity list.

## How joining works

- Installation or enabling starts automatic discovery. You can also click a community card to replace the current queue with that community and the other visible free groups. Direct visits, modified clicks, and links to posts or lessons don't arm that particular page for joining.
- On a community labeled Free, it clicks Join Group. If Skool shows a plan selection page, it selects a plan explicitly labeled Free or $0. It skips paid plans and trials.
- On a recognized membership form, the extension keeps existing answers and selects the first available choice when none is selected. It gives short answers to written questions, such as “I’d like to learn from other members.” Before joining, it reads the Email section of your signed-in Skool Account settings in the same tab and caches the address in session storage. Email questions use that address or your saved override. No additional settings tab is opened. A manual click or keystroke inside the form takes over.
- If the community requires approval, Skool can keep the request pending. If the page layout isn't recognized, you can continue joining manually.

The extension accesses Skool pages only. Your saved draft, custom answers, optional email override, and submission records stay in this browser's extension storage. The draft is transmitted to Skool when publishing, and join answers are submitted to the selected community. An email read from account settings is cached in extension session storage and refreshed on a later start after an hour. Each join attempt expires after two minutes. Disable the extension on the browser's Extensions page to return to ordinary navigation.

## Verification

Run `node tests/browser.mjs --post-only` for installed-extension publication regressions. It requires actual Post-button executions and confirmed feed entries for plain category selectors, General-absent defaults, menus that remain visible after selection, aria-labeled buttons, implicit default categories, and delayed button enablement. These tests use local pages in an isolated Chrome profile and keep one Skool tab.

Run `node tests/modes.mjs` to check combined workflow selection, independent queues and pagination, empty-source fallback, retry pacing, and scanner cleanup. The installed-extension browser suite also checks both options together and verifies alternating new joins and existing-community posts, with one publication per community.

Run `node tests/actions.mjs` to check the 1–2 second action-delay bounds and cancellation when a run pauses or navigates.

Run `node tests/approvals.mjs` for hourly scheduling, durable requests, restarts, approval transitions, uncertain results, and paused/cooldown posting. The installed-extension browser suite fires the real approval alarm against local pages and verifies same-tab checking and restoration, pending/sign-in handling, and a single publication after approval. It advances stored due times rather than waiting an actual hour. Every page request is checked for extra Skool tabs across the full workflow.

Run `node tests/recovery.mjs` for worker restart, missing intent, deadline, bounded reload, stale message, explicit pause, closed tab, stalled pagination, and hung browser operation regressions. The installed-extension browser suite also interrupts a post runner and removes its alarm, verifies automatic recovery and exactly one publication, and checks that unrelated page interactions leave joining enabled.

Recovery tests also erase all session state and restore the exact task, both source queues, and cooldown from durable storage. They check draft retries, replay of safe join UI steps, stale-document generations, error wakeups, and protection against a second submit after a crash. The browser suite erases session state during a pending draft, then requires the same draft to resume and publish once.

The browser suite also selects joined-community mode through the panel, verifies random candidate selection and active memberships, excludes ordinary links and expired memberships, counts actual Post-button executions, recognizes existing own posts, and checks per-draft duplicate protection. Existing-membership visits must leave the new-join totals unchanged.

Run `node tests/browser.mjs` with Node 22+ and a recent Chrome. On systems without Chrome at the default Windows location, set `CHROME_PATH` to its executable. This installs the unpacked extension in a temporary Chrome profile and uses local test pages. With zero community clicks, it must discover and process four communities, continue after a pending request, load the next Discovery page, and keep scanning afterward. Tests also check duplicate/paid exclusion, activity, pause/resume, restarting from the panel, and panel layout. The wait checks verify the 30–60 second deadline, its Chrome alarm, and protection against early wakeups and pause/resume bypasses; they then advance the stored deadline in the isolated test profile to continue quickly. These local tests do not confirm membership in a live Skool community. Run `node tests/browser.mjs --live` to verify automatic discovery and Join Group on live Skool, with zero community clicks, up to the sign-in screen in a fresh profile.
