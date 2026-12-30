# Clean Linux install check

From a committed checkout, run `bash deploy/get-test/run.sh` on a Linux Docker host with cgroup v2.
For one guest use `BASES=ubuntu:24.04 bash deploy/get-test/run.sh` or set `BASES=debian:13`.
Allow internet access, at least 10 GB of memory and room for the Hermes and Node downloads.
The script builds one image at a time. It removes its guests and images on exit, leaving pre-existing base images alone.

The test starts systemd with a private cgroup namespace and SYS_ADMIN to remount the guest's own cgroup tree.
It relaxes Docker's AppArmor and seccomp profiles for systemd. Use a trusted Docker test host. No host path,
Docker socket or account is passed through. All installation commands run as a regular user inside the guest.

The OS comes from a Git archive of HEAD in a new repository with a space in its path. The second guest uses a
Git bundle. Both use the current official Hermes installer and a local test model. The script checks sign-in
and replay over HTTP, talks through Crew, has each agent file a note with the OS's own tools, compares
settings and process IDs on a second run, updates to another commit and uninstalls. Debian also covers three agents, an existing key, an occupied port, and a failed attempt
with the user service manager unavailable. The clock starts when the setup command runs and ends at the
opening file. It excludes Hermes installation and human reading time. With a Playwright Chrome headless shell on the host, the first run also opens the file in a clean browser,
times the signed-in screen, types a message in Crew and waits for the reply on screen. Set `HEADLESS_SHELL_DIR`
to its binary folder if it is outside the usual Playwright cache. Only the binaries are copied. Without it, the
script reports that it checked the HTTP path only.

The phone test makes a code through the same owner route as Settings → Phones. It feeds that code to the
release's stand-in phone on standard input, compares the two numbers, approves it, and checks for the model's
reply. It checks all three profile connections on Debian. After the update, the test moves the guest to a
temporary internal Docker network, restarts the line and pairs again at its new address. The guest keeps its
identity and keys. An unchanged plug-in leaves Hermes running. A stale copy in Debian's profile is replaced.

For a release whose phone plug-in excludes the installed Hermes version, set `EXPECT_PHONES=off`. That run
requires setup to explain the version mismatch, leave the plug-in and its settings out, and complete all the
OS checks. Use the matching checkout for that run. The test never edits the phone release.
