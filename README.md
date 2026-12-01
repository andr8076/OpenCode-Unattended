# OpenCode Unattended — v0.2.0 development preview

An opt-in, session-scoped OpenCode 2 server plugin for continuous task execution, quota-aware recovery, durable checkpoints, and optional timed Linux suspension and poweroff. This is a new implementation, not a fork of another plugin. Its controller and policy are unit-tested, and live OpenCode 2.4.2 integration and real Go model execution have been smoke-tested on Build-Arch. Physical power management is not yet validated. Do not enable unattended power actions until a controlled hardware test passes.

## Defaults and behavior

- Normal sessions are not enrolled automatically. Start with `/unattended <objective>`; do not run native `/goal`, other auto-continue plugins or other automation loops in that same session.
- The plugin continues the original objective after execution ends, including clean stops and unfinished milestones. It asks for compact progress reports and uses a separate same-model review only when completion is proposed.
- Rolling quota reset within 60 minutes: wait, then query quota again before continuing. Reset beyond 60 minutes, weekly quota or monthly quota exhausted: checkpoint and pause. If timed suspension is explicitly enabled, a verified rolling reset 15 minutes–5 hours away can instead trigger timed sleep, with a 60-second wake buffer. Weekly/monthly exhaustion never triggers sleep.
- Network/provider errors: retry at 30-second intervals for a maximum of one hour from the first failure, not one hour from each retry. Known authorization/payment failures and unknown failures pause without shutdown.
- Context overflow: request native compaction, then continue. Repeated compaction failures are bounded. Tests should be fixed and rerun before a completion candidate is accepted.
- Model and agent selection are checked before every new round. The plugin does not change models, purchase anything or grant agent permissions. Turn off Extra Usage in your OpenCode Go Console before unattended use: the provider may otherwise fall back to paid credits during an agent turn. The instruction to avoid subagents is advisory, not a security sandbox; audit your other agents, tools and paid-provider configuration separately.
- 100 automatic rounds and six rounds without a changed checkpoint are the preview's default circuit breakers; both may be adjusted with plugin options. A stall pauses without shutdown. Checkpoint reports are a heuristic, not a filesystem progress detector.
- Automatic shutdown is **off by default**, including after restart and manual resume. When explicitly armed, eligible pauses (long quota wait/exhausted quota/one-hour outage) may trigger a five-minute, cancellable shutdown. Completion shutdown additionally requires a successful user-configured verification command. Without a configured verification command, completion ends after the AI review and leaves the computer on.
- Manual stop, agent-reported blockers, safety-limit pauses, unknown errors and payment/authentication failures never shut down the machine.
- This uses `systemctl poweroff` without sudo or force. On Linux, sleep and idle inhibition are acquired with `systemd-inhibit`; acquisition must be confirmed or the unattended task pauses. These temporary locks are released at exit/pause and before intentional timed sleep, then reacquired after wake. Automatic power actions also require one locked, idle, active local graphical session belonging to the current user, no other observed active OpenCode work, and non-interactive OS permission. No force flags or inhibitor bypasses are used. Shutdown is not appropriate for servers running on remote machines. New observed execution in any session cancels pending shutdown; the preview cannot guarantee knowledge of other already-running sessions, unrelated processes or background jobs. Only arm it when those are safe to stop.

## Installation — manual, for a test project first

1. Check `opencode --version`. This targets the documented OpenCode 2 server Promise API, not 1.x. Exact installed-version compatibility must be established before use.
2. Extract this directory to a stable location such as `~/.local/share/opencode-plugins/unattended`. Run `node --test` inside the directory (Node 22 or compatible). Install the compatible `@opencode/plugin` dependency using your usual package manager if the host requires it. `package.json` pins the OpenCode 2.4.2 SDK used for the live smoke test; validate again before upgrading.
3. Back up your existing OpenCode config. In a **test project's** `opencode.json(c)`, append this plugin entry to the existing `plugins` array (do not replace other settings). Substitute the actual absolute directory, not the example placeholder:

```json
{
  "package": "/home/YOUR_USER/.local/share/opencode-plugins/unattended",
  "options": {
    "allowLocalShutdown": false,
    "allowLocalSuspend": false,
    "wakeTestPassed": false,
    "maxRounds": 100,
    "maxNoProgress": 6
  }
}
```

4. Restart the OpenCode server and select a Go model. The adapter follows the actual Go provider integration, which may be the shared `opencode` account on OpenCode 2.4. The documented usage endpoint requires an API key; the browser sign-in alone did not pass quota authentication during live testing. For a dedicated usage-only key from the same Go account and workspace, run `python3 configure-key.py` from the repository in a local interactive terminal. The key is entered without echo and stored outside the repository in `~/.config/opencode-unattended/go-api-key` (or under XDG_CONFIG_HOME), readable only by the owning user. The private key file takes precedence over the environment variable and stored provider credential; unsafe file permissions cause quota checking to fail closed. The `OPENCODE_GO_API_KEY` environment variable remains an alternative. This is a local plaintext credential file, not encrypted keyring storage. Do not paste the key into a prompt, project config, or logs. If Go quota cannot be verified, the controller pauses instead of sending inference requests. The fallback key must match the model's actual account. The quota endpoint is fixed to HTTPS on opencode.ai, and redirects are refused.
5. Run `/unattended settings` to verify command registration. Check server logs if the command is missing. Test the mode with a disposable project and a small bounded coding request. Verify normal sessions are unchanged and quotas/checkpoints are correctly reported.
6. Only after testing, for a specific trusted local project, you may set `allowLocalShutdown: true` and a user-selected test argv, e.g. `"verificationCommand": ["npm", "test"]` for a project that actually uses npm. This executes the fixed user-configured command directly, without shell interpolation, in the plugin location directory, with a ten-minute timeout. A test failure returns to implementation. This command runs with the server's OS permissions: configure only commands you trust, in trusted projects. It is not a substitute for checking every requirement. Restart the server after changing plugin options. Then use `/unattended shutdown on` while the task is active. Keep actual poweroff disabled during smoke tests.

## Commands

| Command | Effect |
| --- | --- |
| `/unattended Implement ...` | Enroll this session and start work |
| `/unattended resume` | Resume a saved checkpoint in the same session, shutdown disarmed |
| `/unattended status` | Show state, reason, model, quota/reset checkpoint and pending shutdown |
| `/unattended settings` | Show policy defaults and current session state |
| `/unattended stop` | Stop and interrupt without shutdown |
| `/unattended shutdown on` | Arm this active task, if local capability enabled |
| `/unattended shutdown off` | Disarm and cancel any pending poweroff |
| `/unattend suspend on` | Arm timed sleep for this active task, if local capability and hardware test are enabled |
| `/unattend suspend off` | Disarm timed sleep; cancel pending countdown |
| `/unattend suspend on shutdown on` | Arm both independently for the active unattended task |
| `/unattend suspend on shutdown on -- Implement ...` | Start a new unattended task with both explicitly armed |
| `/unattend suspend on shutdown on -- resume` | Resume the saved session with both explicitly armed |

`/unattend` and `/unattended` are exact aliases. Without arguments, either displays status. Settings-only commands require an active unattended task to turn power features on. They can change during active execution or a quota wait. Both features are disarmed on a manual resume unless explicitly selected again; an ordinary suspend/resume preserves them in memory. Power options are session-local, not global defaults. The status includes the most recent quota snapshot, next action, capability gates and pending timers.

## Timed suspension — optional Linux setup

Build-Arch passed the physical two-minute systemd wake timer test on 2026-12-01: deep sleep began at 09:16:49 CET and resumed at 09:18:52, three seconds after the scheduled wake. Network connectivity recovered within two seconds; no reboot or residual alarm occurred. The root-owned helper matches the repository. The local integration test `node power-smoke.mjs` also passed on 2026-12-01: deep sleep at 12:18:36, wake at 12:20:41, simulated task completed at 12:20:42 CET. The actual privileged helper armed and cancelled the timer noninteractively, quota was checked four times (twice after wake), and there were no residual alarms or inhibitors. This test, which uses the real power adapter and simulated quota and inference, and never shuts down. Run it locally after installing the narrow helper permission below, then save all work and allow the 15-second countdown. This explicitly started local test permits an unlocked desktop; installed plugin safety checks are unchanged. It records the result under XDG_STATE_HOME (default ~/.local/state/opencode-unattended/power-smoke.json).

This version uses a **systemd system wake timer** (`WakeSystem=yes`), which requires privileged timer creation and hardware wake support. It does not write or clear the RTC alarm directly. The plugin refuses to compete with an existing visible RTC alarm or another helper-managed timer. It uses `systemctl --no-ask-password --check-inhibitors=yes suspend`, not direct kernel sleep or forced sleep. The timer fires a harmless `/usr/bin/true` service; the existing desktop and agent session resume from RAM. A locked screen does not require automatic login. No permanent KDE, login or sleep configuration is modified.

Power commands remain unavailable until explicitly enabled in plugin options. The actual wake timer requires a narrowly scoped, reviewed, root-owned helper. **Do not grant sudo access to the project directory, node, python, systemd-run, rtcwake, systemctl, or a shell.** Install only the supplied helper as root, after inspecting it, and only on a trusted local machine. This is manual setup, not an automatic installation:

```bash
sudo install -d -o root -g root -m 0755 /usr/local/libexec
sudo install -o root -g root -m 0755 opencode-unattend-wake /usr/local/libexec/opencode-unattend-wake
sudo visudo -f /etc/sudoers.d/opencode-unattend-wake
```

In that sudoers file, replace `YOUR_USER` with your actual Linux username (sudo 1.9.10+ supports the anchored argument regex):

```sudoers
YOUR_USER ALL=(root) NOPASSWD: /usr/local/libexec/opencode-unattend-wake ^(arm|cancel) [0-9]+$
```

Validate with `sudo visudo -c`. The helper accepts only `arm` or `cancel` plus a numeric epoch. Arm is limited to 60 seconds–5 hours plus buffer, rejects existing alarms/other helper timers, creates a fixed-purpose transient unit and checks its active wake property. Cancel targets only the exact timer for the invoking user and epoch. Do not run OpenCode as root. The helper is not a security sandbox: any process running as the permitted user can invoke these narrow operations, so keep ordinary agent permissions appropriately restricted.

### One-time controlled wake test (save all work first)

Do this **only when physically at the PC**, with no important background work or other users. Do not enable unattended suspension yet. The following commands intentionally schedule wake and suspend; they are not part of automated tests. Keep the epoch value for cleanup.

```bash
wake_epoch=$(($(date +%s)+120))
sudo -n /usr/local/libexec/opencode-unattend-wake arm "$wake_epoch"
# Only if arm succeeds, and you are ready for a real sleep test:
systemctl --no-ask-password --check-inhibitors=yes suspend
# After the PC has actually woken (not immediately after systemctl returns):
sudo -n /usr/local/libexec/opencode-unattend-wake cancel "$wake_epoch"
```

Confirm it woke without pressing the power button, the network reconnects, and your locked KDE session and running programs are intact. If it does not wake, manually wake it and leave timed suspension disabled. A successful timer creation alone does not demonstrate hardware compatibility. Then separately enable `allowLocalSuspend: true` and `wakeTestPassed: true` in trusted local plugin options, restart OpenCode and run a small integration test. The wakeTestPassed gate is a user assertion, not an automated hardware proof. If you also want shutdown, independently enable `allowLocalShutdown: true` and configure verification. No hardware test is run by a slash command in this preview.

### Runtime safeguards

- 15 minute minimum and 5 hour maximum quota-reset interval, 60 second wake buffer, 30 second cancellable pre-suspend countdown. Fresh quota information must confirm the same reset before arming sleep.
- Weekly/monthly quota exhaustion takes precedence. Network and provider outages keep the original one-hour retry budget; they do not trigger timed sleep.
- Screen must be locked **and** logind must report it idle, with no second active user session. Merely requesting power management is not permission to interrupt desktop activity. If KDE does not expose the expected idle/locked state, power actions are refused rather than guessed.
- The power adapter checks known RTC alarm state and uses a systemd timer; it never clears a third-party alarm. This cannot prove that unrelated firmware or another application will not schedule an alarm concurrently.
- Sleep/idle inhibitor is confirmed before work. Release happens only after a wake timer is armed; explicit OS inhibitor checks remain enabled. The adapter restores its inhibitor before further work. It does not disable screen locking or monitor blanking.
- Actual suspend is inferred from a wall-clock versus monotonic-clock gap because `systemctl suspend` returns when enqueued. If no sleep is observed or cleanup is uncertain, pause safely. Large wall-clock jumps can affect this heuristic; live validation is required.
- Expected wake: recheck quota and connectivity before inference. If network is unavailable, use bounded recovery. Repeated separate quota windows can each suspend once.
- Early wake or refused sleep: suppress further suspension in the current quota window and disarm shutdown to protect a user who may have returned to the PC. Fall back to the original awake wait/pause rules. If sleep or timer cleanup is uncertain, pause immediately without shutdown. Explicit re-arming is possible after review. These are deliberately conservative changes from v0.1.0.
- Poweroff retains a five-minute cancellation window and is also subject to locked/idle checks and system inhibitors. Manual stop never schedules shutdown. Other observed OpenCode activity disarms pending shutdown.
- No automatic purchases, model changes, credential storage, auto-login, permanent power overrides, or forced power actions. No guaranteed detection of all unrelated workloads, downloads, VMs, other server instances or hardware failures: only enable when those can safely be interrupted.
- If the process crashes after creating its timer, the fixed-purpose timer may still fire once at the planned time. It cannot run arbitrary code, suspend or shut down the machine. Inspect `systemctl list-timers --all` and cancel the known exact helper epoch if needed.

### Optional local shutdown integration test

Save all work and close other applications. Run `node shutdown-smoke.mjs --poweroff` locally as your regular user only when ready for a real poweroff. It simulates weekly quota exhaustion, saves and disarms a durable checkpoint before requesting normal systemd shutdown, and gives a 30-second Ctrl+C cancellation window. No inference is performed. Like the local wake fixture, it permits an unlocked desktop solely in the explicitly started test. Switch the computer back on to verify the previous boot journal and the saved test report. The regular plugin retains its five-minute delay and lock/idle requirements.

## Desktop status display

The optional GUI entry reads the currently routed local session inbox and displays tagged unattended notices as desktop toasts. It recognizes older status/settings responses, shows the newest queued notice on first visit, and displays subsequent notices once per window. The Copy details action copies the full response. No inference is requested. The GUI is a dependency-free CommonJS bundle targeting the OpenCode 2.4.2 desktop SDK. Restart the desktop application if it does not load the new GUI export after updating.

## Checkpoints

The plugin stores the original objective, session ID, selected model/agent, latest progress report, verification evidence, retry timestamps, reset time, and stop reason using OpenCode's plugin storage. Existing conversation and working-tree files remain in their normal locations. This is **not a backup, commit, or filesystem snapshot**. On a restart, open the same OpenCode session, select the original model and agent, and use `/unattended resume`. The plugin does not auto-resume after server restart; native server restart/continuity behavior is separate. Power loss during a write is not guaranteed recoverable.

## Tests and limitations

`node --test` runs mocked controller, quota-policy, power-policy, SDK adapter and Linux adapter tests, including simulated shutdown, timed suspension, multi-window recovery, early wake and inhibitor restoration. It does not contact the quota service, create a real wake timer, suspend or shut down the PC. `node --check index.js`, `node --check adapter.js` check syntax. OpenCode 2.4.2 live smoke testing on Build-Arch confirmed loading, both command aliases, disabled power gates, and checkpointing when quota authentication is unavailable. Notices use `resume: false` to avoid starting inference; they remain in the session inbox until delivered. Desktop GUI display is handled by the optional GUI entry; immediate TUI status display remains unverified. A deterministic local model fixture (using a test-only provider and quota stub, no Go inference) also verified automatic continuation after premature stops, a four-round stall pause, direct completion reporting, and a separate tool-free reviewer that completed the task in two rounds. Real systemd sleep/idle inhibitor acquisition and release passed on Build-Arch. Further Build-Arch tests confirmed checkpoint recovery after project reload, manual stop, context overflow followed by compaction and completion, and checkpoint recovery after a full isolated server restart followed by resume and completion. The last two used a deterministic local model and simulated quotas. Real Go quota authentication failed closed before inference, with zero inference tokens. The actual Linux power adapter refused both actions while the desktop was unlocked and active. A later test with a dedicated usage-only key successfully retrieved real Go quota and completed a disposable coding task using DeepSeek V4.1 Flash. The model created a file, verified it with terminal commands, reported completion, and passed a separate same-model review; a byte-for-byte external check confirmed the result. Both power options remained disabled. Physical wake and the controller/adapter sleep-and-resume integration have passed using simulated quota and task execution. The local physical shutdown integration test also passed on Build-Arch on 2026-12-01: simulated weekly exhaustion at 12:26:39 CET, durable disarmed checkpoint before poweroff at 12:27:09, normal system shutdown at 12:27:10, and subsequent boot at 12:29:22 with the saved checkpoint intact. Interactive permission prompts and immediate TUI status display remain unverified. The test permitted an unlocked XFCE desktop only in its standalone process; normal automatic power actions still require a locked, idle desktop. The reviewer is a separate generation using the same model, not an independent external model; it can make mistakes, and only the configured verification command's actual exit status is deterministic. Review consumes Go quota. Quota is checked before each controller-initiated round, not before each individual tool/model step inside the agent. If quota is reached in a round the provider error is handled when execution settles. The plugin cannot guarantee preemption of an in-flight model request that hangs indefinitely. It intentionally does not auto-approve permissions or purchase credits. Before a power action, the adapter additionally checks managed-server activity and foreign OpenCode Unattended sleep inhibitors. Independent OpenCode server instances and non-OpenCode applications are not fully coordinated; use the managed server only for unattended power actions. Run only one controller for a session.

## Source references

- OpenCode 2 server plugin API: https://opencode.ai/docs/build/plugins/server/
- Plugin loading: https://opencode.ai/docs/build/plugins/
- Go quota API: https://opencode.ai/docs/console/go/#usage
- OpenCode API and event schemas: https://opencode.ai/docs/api
- systemd timer WakeSystem: https://man.archlinux.org/man/systemd.timer.5.en
- systemd inhibitor handling: https://man.archlinux.org/man/systemd-inhibit.1.en
- systemctl sleep and inhibitor checks: https://man.archlinux.org/man/systemctl.1.en

## Files

- `policy.js`: pure quota, retry, error and shutdown policies.
- `controller.js`: session-scoped controller, persistence and timers.
- `adapter.js`: OpenCode SDK integration.
- `power-policy.js`: combined power command parser and timed-suspension policy.
- `linux-power.js`: Linux power guards, verified inhibitors, simulated-testable wake timer integration.
- `opencode-unattend-wake`: optional narrowly scoped root-owned systemd wake timer helper.
- `index.js`: plugin entry point.
- `*.test.js`: simulated tests.
