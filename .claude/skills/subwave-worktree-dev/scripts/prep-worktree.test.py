"""Run with python3 prep-worktree.test.py; requires Git, Bash and Docker Compose.

Uses actual prep and Compose parsing in temporary Git worktrees, without starting
containers or reading any operator configuration. running-stacks.sh is driven by a
fake `docker` on PATH, so no container is listed or touched either.
"""

import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("prep-worktree.sh")
STACKS = Path(__file__).with_name("running-stacks.sh")
REPO = SCRIPT.parents[4]
FAKE_DOCKER = """#!/bin/sh
# ps -q -> FAKE_DOCKER_IDS; ps (rows) -> FAKE_DOCKER_ROWS, whose fields are written
# with | and joined here with the separator the --format asks for (a unit separator
# or a tab), as docker would; inspect -> the /var/sub-wave source
# (FAKE_DOCKER_STATION) or name<TAB>source lines (FAKE_DOCKER_MOUNTS).
[ -n "$FAKE_DOCKER_FAIL" ] && exit 1
us=$(printf '\\037')
case "$1" in
  ps) if [ "$2" = "-q" ]; then cat "$FAKE_DOCKER_IDS"
      else case "$*" in *"$us"*) tr '|' "$us" < "$FAKE_DOCKER_ROWS" ;; *) tr '|' '\\t' < "$FAKE_DOCKER_ROWS" ;; esac; fi ;;
  inspect) case "$*" in *Destination*) cat "$FAKE_DOCKER_STATION" ;; *) cat "$FAKE_DOCKER_MOUNTS" ;; esac ;;
esac
"""

# An rm that removes everything it is given except entries named `stubborn`, then
# fails: a delete cut short partway, as files the containers own cut a real one.
STUBBORN_RM = """#!/usr/bin/env python3
import os, sys
failed = False
def remove(p):
    global failed
    if os.path.basename(p) == "stubborn":
        failed = True
        return
    if os.path.isdir(p) and not os.path.islink(p):
        for e in os.listdir(p):
            remove(os.path.join(p, e))
        try:
            os.rmdir(p)
        except OSError:
            failed = True
    elif os.path.lexists(p):
        os.unlink(p)
for a in sys.argv[1:]:
    if a != "--" and not a.startswith("-"):
        remove(a)
sys.exit(1 if failed else 0)
"""


def fake_docker(base):
    """A fake docker under `base`, and the env that points the scripts at it."""
    tool = base / "fake-docker"
    tool.write_text(FAKE_DOCKER)
    tool.chmod(0o755)
    files = {}
    for key in ("IDS", "ROWS", "STATION", "MOUNTS"):
        files[key] = base / f"docker-{key.lower()}"
        files[key].write_text("")
    env = {"SUBWAVE_DOCKER": str(tool), **{f"FAKE_DOCKER_{k}": str(v) for k, v in files.items()}}
    return env, files


BLOCK = (
    "# This worktree's station data, kept outside it by prep-worktree.sh. Removing the\n"
    "# worktree leaves it: delete the folder yourself when you are done with it.\n"
)


class PrepWorktreeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="subwave-prep-test-")
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        private_home = self.base / "home"
        private_home.mkdir()
        self.env = {
            "PATH": os.environ["PATH"],
            "HOME": str(private_home),
            "TMPDIR": str(self.base),
            "LC_ALL": "C",
            "GIT_CONFIG_NOSYSTEM": "1",
        }
        self.main = self.base / "main"
        self.target = self.base / "worktree"
        self.run_command(["git", "init", "--quiet", str(self.main)])
        for name in ["controller", "web", "docker"]:
            directory = self.main / name
            directory.mkdir()
            (directory / ".gitkeep").touch()
        shutil.copyfile(REPO / "docker-compose.dev.yml", self.main / "docker-compose.dev.yml")
        self.run_command(["git", "-C", str(self.main), "add", "."])
        self.run_command([
            "git", "-C", str(self.main), "-c", "user.name=Fixture",
            "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "fixture",
        ])
        self.run_command([
            "git", "-C", str(self.main), "worktree", "add", "--quiet",
            "--detach", str(self.target), "HEAD",
        ])
        self.root = "ADMIN_USER=root\nADMIN_PASS=rootpass\nSITE_URL=http://localhost:7700"
        (self.main / ".env").write_text(self.root)
        # Prep asks docker which stacks use a folder; by default nothing runs.
        docker_env, self.docker = fake_docker(self.base)
        self.env.update(docker_env)

    def run_command(self, args, **kwargs):
        result = subprocess.run(
            args, env=self.env, cwd=self.base, capture_output=True, text=True, **kwargs,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def legacy(self, text):
        (self.main / "controller/.env").write_text(text)

    def prep(self, host="localhost"):
        source = self.snapshot(self.main, exclude_git=True)
        self.env["SUBWAVE_DEV_HOST"] = host
        self.run_command(["bash", str(SCRIPT), "--skip-npm", str(self.target)])
        self.assertEqual(self.snapshot(self.main, exclude_git=True), source)
        prepared = self.snapshot(self.target)
        self.run_command(["bash", str(SCRIPT), "--skip-npm", str(self.target)])
        self.assertEqual(self.snapshot(self.target), prepared, "rerun changed file contents")

    @staticmethod
    def snapshot(directory, exclude_git=False):
        return {
            str(path.relative_to(directory)): path.read_bytes()
            for path in directory.rglob("*")
            if path.is_file() and not (exclude_git and ".git" in path.relative_to(directory).parts)
        }

    def compose(self, env_file=None, project_env=None):
        compose_file = self.target / "docker-compose.dev.yml"
        default_env = self.target / ".env"
        if env_file is not None:
            default_env = self.main / ".env" if (self.main / ".env").exists() else env_file
            compose_file = self.base / "source-compose.yml"
            compose_file.write_text(
                "services:\n  controller:\n    image: scratch\n    env_file:\n      - "
                + json.dumps(str(env_file)) + "\n"
            )
        output = self.run_command([
            "docker", "compose", "--project-name", "prep-regression",
            "--project-directory", str(self.target), "--env-file", str(project_env or default_env),
            "-f", str(compose_file), "config", "--format", "json",
        ])
        return json.loads(output)["services"]

    def mount(self, service="controller", target="/var/sub-wave"):
        for volume in self.compose()[service].get("volumes", []):
            if volume.get("target") == target:
                return volume["source"]
        self.fail(f"{service} has no mount at {target}")

    def own_state(self):
        return self.mount()

    def run_prep(self, *flags, env=None):
        return subprocess.run(
            ["bash", str(SCRIPT), "--skip-npm", *flags, str(self.target)],
            env={**self.env, **(env or {})}, cwd=self.base, capture_output=True, text=True,
        )

    def test_root_precedence_normalizes_export_and_whitespace(self):
        root = " export ADMIN_PASS = rootpass\nEMPTY =\n"
        (self.target / ".env").write_text(root)
        self.legacy("ADMIN_PASS=legacy\n export EMPTY = legacy\n  NAVIDROME_USER = user\n")
        self.prep()
        self.assertTrue((self.target / ".env").read_text().startswith(root))
        values = self.compose()["controller"]["environment"]
        self.assertEqual(values["ADMIN_PASS"], "rootpass")
        self.assertEqual(values["EMPTY"], "")
        self.assertEqual(values["NAVIDROME_USER"], "user")

    def test_icecast_exclusions_normalize_export_and_whitespace(self):
        self.legacy(
            "export ICECAST_SOURCE_PASSWORD=legacy\n"
            "  ICECAST_ADMIN_PASSWORD = legacy\n\t export ICECAST_RELAY_PASSWORD=legacy\n"
            "NAVIDROME_USER=user\n"
        )
        self.prep()
        services = self.compose()
        for key in ["ICECAST_SOURCE_PASSWORD", "ICECAST_ADMIN_PASSWORD", "ICECAST_RELAY_PASSWORD"]:
            self.assertNotIn(key, services["controller"]["environment"])
            self.assertEqual(services["broadcast"]["environment"][key], "")

    def test_duplicate_assignments_keep_last_value_and_interpolation_order(self):
        text = (
            "NAVIDROME_URL=http://stale:4533\nBEFORE=${NAVIDROME_URL}\n"
            "NAVIDROME_URL=http://current:4533\nAFTER=${NAVIDROME_URL}\n"
        )
        self.legacy(text)
        self.prep()
        # Root .env is read both for project substitution and as env_file. Compare
        # to the same unmodified assignments in that context, not a legacy-only
        # env_file that does not also supply project substitution variables.
        reference = self.base / "reference.env"
        reference.write_text(self.root + "\n" + text)
        expected = self.compose(reference, project_env=reference)["controller"]["environment"]
        actual = self.compose()["controller"]["environment"]
        for key in ["NAVIDROME_URL", "BEFORE", "AFTER"]:
            self.assertEqual(actual[key], expected[key])
        self.assertEqual(actual["NAVIDROME_URL"], "http://current:4533")
        self.assertIn(text, (self.target / ".env").read_text())

    def test_multiline_values_and_escaped_quotes_are_complete_records(self):
        text = (
            "NAVIDROME_PASS='first\nNAVIDROME_USER=inside-value\n"
            "ICECAST_SOURCE_PASSWORD=inside-value\n# literal comment\nlast'\n"
            'DOUBLE="first \\"quoted\\"\nsecond" # comment with a quote\n'
            "SINGLE='can\\'t\nstop'\n"
            'BACKSLASH="two\\\\"\nNEXT=value\n'
        )
        self.legacy(text)
        self.prep()
        expected = self.compose(self.main / "controller/.env")["controller"]["environment"]
        actual = self.compose()["controller"]["environment"]
        for key, value in expected.items():
            self.assertEqual(actual[key], value)
        self.assertNotIn("NAVIDROME_USER", actual)
        self.assertNotIn("ICECAST_SOURCE_PASSWORD", actual)
        self.assertIn(text, (self.target / ".env").read_text())

    def test_assignment_text_inside_root_multiline_does_not_claim_a_key(self):
        root = "DOCUMENT='first\nNAVIDROME_USER=not-an-assignment\nlast'\n"
        (self.target / ".env").write_text(root)
        self.legacy("NAVIDROME_USER=real-user\n")
        self.prep()
        self.assertEqual(self.compose()["controller"]["environment"]["NAVIDROME_USER"], "real-user")
        self.assertTrue((self.target / ".env").read_text().startswith(root))

    def test_literal_values_are_never_executed_or_requoted(self):
        sentinel = self.base / "must-not-exist"
        text = (
            f"NAVIDROME_PASS='$(touch {sentinel})'\n"
            "LITERAL='${MISSING:-literal} # hash'\n"
            'EXPANDED="${ADMIN_PASS}-suffix"\n'
        )
        self.legacy(text)
        self.prep()
        expected = self.compose(self.main / "controller/.env")["controller"]["environment"]
        actual = self.compose()["controller"]["environment"]
        self.assertFalse(sentinel.exists())
        self.assertEqual(actual["NAVIDROME_PASS"], expected["NAVIDROME_PASS"])
        self.assertEqual(actual["LITERAL"], expected["LITERAL"])
        self.assertEqual(actual["EXPANDED"], "rootpass-suffix")
        self.assertIn(text, (self.target / ".env").read_text())

    def test_missing_root_and_crlf_without_final_newline(self):
        (self.main / ".env").unlink()
        text = "# comment\r\n export NAVIDROME_USER = user\r\nNAVIDROME_PASS='pass'"
        (self.main / "controller/.env").write_bytes(text.encode())
        self.prep()
        values = self.compose()["controller"]["environment"]
        self.assertEqual(values["NAVIDROME_USER"], "user")
        self.assertEqual(values["NAVIDROME_PASS"], "pass")

    def test_comments_only_legacy_does_not_change_root_without_final_newline(self):
        self.legacy("# NAVIDROME_PASS=comment\n\n   # export ADMIN_PASS=comment\n")
        self.prep()
        # Nothing folded in: the root as it was, then only the worktree's own STATE_DIR.
        self.assertEqual((self.target / ".env").read_text(),
                         self.root + "\n" + BLOCK + f"STATE_DIR={self.own_state()}\n")
        self.assertEqual(self.compose()["controller"]["environment"]["ADMIN_PASS"], "rootpass")

    def test_unterminated_quote_does_not_append_partial_records_or_log_values(self):
        self.legacy("NAVIDROME_USER=user\nNAVIDROME_PASS='secret-without-closing-quote\n")
        result = subprocess.run(
            ["bash", str(SCRIPT), "--skip-npm", str(self.target)],
            env=self.env, cwd=self.base, capture_output=True, text=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unterminated quoted dotenv value", result.stderr)
        self.assertNotIn("secret-without-closing-quote", result.stdout + result.stderr)
        self.assertEqual((self.target / ".env").read_text(), self.root)

    # ── station data outside the worktree ───────────────────────────────────

    def test_station_data_lives_outside_the_worktree_one_folder_each(self):
        self.prep()
        state = Path(self.own_state())
        self.assertTrue(state.is_absolute())
        for outside in (self.target, self.main):
            self.assertNotIn(outside.resolve(), [state.resolve(), *state.resolve().parents])
        self.assertTrue((state / "logs").is_dir() and (state / "voice").is_dir())
        self.assertEqual(self.mount("broadcast"), str(state))
        self.assertEqual(self.mount("router", "/var/sub-wave-router"), str(state / "router"))
        self.assertTrue(str(state).startswith(str(self.base / "home/.local/state/subwave/worktree-stations/")))
        self.assertTrue((self.target / ".env").read_text().endswith(BLOCK + f"STATE_DIR={state}\n"))
        # A second worktree gets a folder of its own.
        first = self.target
        self.target = self.base / "worktree-two"
        self.run_command(["git", "-C", str(self.main), "worktree", "add", "--quiet", "--detach", str(self.target), "HEAD"])
        self.prep()
        self.assertNotEqual(self.own_state(), str(state))
        self.target = first

    def main_station(self):
        """Main keeps its station outside its checkout, named in its .env, as a
        main that moved its data out does."""
        station = self.base / "main-station"
        station.mkdir()
        (station / "settings.json").write_text('{"from": "main station"}')
        (self.main / ".env").write_text(
            self.root + f"\nSTATE_DIR={station}\nexport STEMS_DIR = {self.base / 'main-stems'}\n")
        return station

    def test_main_state_and_stems_dirs_never_reach_a_worktree(self):
        station = self.main_station()
        self.legacy(f"STATE_DIR={self.base / 'legacy-station'}\nSTEMS_DIR={self.base / 'legacy-stems'}\n")
        before = self.snapshot(station)
        self.prep()
        text = (self.target / ".env").read_text()
        for leaked in ("main-station", "main-stems", "legacy-station", "legacy-stems"):
            self.assertNotIn(leaked, text)
        state = Path(self.own_state())
        self.assertNotEqual(state.resolve(), station.resolve())
        self.assertEqual(self.mount("controller", "/var/sub-wave/stems"), str(state / "stems"))
        # Mirrored from main's own station, wherever its .env puts it.
        self.assertEqual((state / "settings.json").read_text(), '{"from": "main station"}')
        self.assertEqual(self.snapshot(station), before, "main's station must not be touched")

    def test_a_worktree_an_older_prep_pointed_at_main_is_repointed(self):
        station = self.main_station()
        shutil.copyfile(self.main / ".env", self.target / ".env")   # what the old prep did
        before = self.snapshot(station)
        result = self.run_prep()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("named the main checkout's station", result.stdout)
        self.assertIn("left out STEMS_DIR", result.stdout)
        self.assertNotEqual(Path(self.own_state()).resolve(), station.resolve())
        self.assertNotIn("main-station", (self.target / ".env").read_text())
        self.assertEqual(self.snapshot(station), before)
        self.prep()   # and it stays repointed: a rerun changes nothing

    def test_a_station_folder_inside_main_is_refused(self):
        result = self.run_prep(env={"SUBWAVE_WORKTREE_STATE_ROOT": str(self.main / "state" / "worktrees")})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("main checkout's station data", result.stderr)

    def test_a_shell_exported_state_dir_is_named_and_ignored(self):
        station = self.main_station()
        result = self.run_prep(env={"STATE_DIR": str(station)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("this shell exports STATE_DIR", result.stdout)
        self.assertIn("env -u STATE_DIR -u STEMS_DIR docker compose", result.stdout)
        self.assertNotEqual(Path(self.own_state()).resolve(), station.resolve())

    def old_layout(self):
        (self.target / ".env").write_text(self.root + "\n")
        old = self.target / "state"
        old.mkdir()
        (old / "settings.json").write_text('{"from": "old worktree station"}')
        return old

    def test_a_worktree_staged_the_old_way_keeps_its_state_until_asked(self):
        old = self.old_layout()
        result = self.run_prep()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("staged the old way", result.stdout)
        self.assertNotIn("STATE_DIR", (self.target / ".env").read_text())
        self.assertEqual(Path(self.own_state()).resolve(), old.resolve())
        self.assertEqual((old / "settings.json").read_text(), '{"from": "old worktree station"}')

        result = self.run_prep("--move-state")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        state = Path(self.own_state())
        self.assertNotEqual(state.resolve(), old.resolve())
        self.assertFalse(old.exists())
        self.assertEqual((state / "settings.json").read_text(), '{"from": "old worktree station"}')
        self.assertIn(f"STATE_DIR={state}", (self.target / ".env").read_text())

    @unittest.skipUnless(Path("/dev/shm").is_dir(), "needs a second filesystem")
    def test_move_state_refuses_another_disk(self):
        if os.stat("/dev/shm").st_dev == os.stat(self.base).st_dev:
            self.skipTest("/dev/shm is on the test's own filesystem")
        old = self.old_layout()
        other = Path(tempfile.mkdtemp(prefix="subwave-prep-other-", dir="/dev/shm"))
        self.addCleanup(shutil.rmtree, other, True)
        env_before = (self.target / ".env").read_text()
        result = self.run_prep("--move-state", env={"SUBWAVE_WORKTREE_STATE_ROOT": str(other)})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("on another disk", result.stderr)
        self.assertEqual((old / "settings.json").read_text(), '{"from": "old worktree station"}')
        self.assertEqual((self.target / ".env").read_text(), env_before)
        self.assertEqual(list(other.iterdir()), [])

    # ── Compose's own reading of a path ────────────────────────────────────

    def home_station(self):
        station = self.base / "home" / "main-station"
        station.mkdir()
        (station / "settings.json").write_text('{"from": "main station at home"}')
        return station

    def test_a_home_relative_main_station_is_found_and_mirrored(self):
        station = self.home_station()
        for spelling in ("~/main-station", "$HOME/main-station", '"${HOME}/main-station"'):
            with self.subTest(spelling=spelling):
                (self.main / ".env").write_text(self.root + f"\nSTATE_DIR={spelling}\n")
                own = self.base / "home/.local/state/subwave/worktree-stations"
                shutil.rmtree(own, ignore_errors=True)
                (self.target / ".env").unlink(missing_ok=True)
                result = self.run_prep()
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                state = Path(self.own_state())
                self.assertNotEqual(state.resolve(), station.resolve())
                self.assertEqual((state / "settings.json").read_text(), '{"from": "main station at home"}')

    def test_a_worktree_pointed_at_main_through_home_is_repointed(self):
        station = self.home_station()
        # Main names its station through ~, and an older prep copied that .env whole.
        (self.main / ".env").write_text(self.root + "\nSTATE_DIR=~/main-station\n")
        before = self.snapshot(station)
        for spelling in ("~/main-station", "$HOME/main-station", "${HOME}/main-station", '"~/main-station"'):
            with self.subTest(spelling=spelling):
                (self.target / ".env").write_text(self.root + f"\nSTATE_DIR={spelling}\n")
                result = self.run_prep()
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("named the main checkout's station", result.stdout)
                self.assertNotEqual(Path(self.own_state()).resolve(), station.resolve())
                self.assertFalse((self.target / "~").exists(), "no literal ~ folder in the worktree")
        self.assertEqual(self.snapshot(station), before)

    def test_any_other_dollar_in_a_station_path_stops_prep(self):
        for value in ("${XDG_DATA_HOME:-/tmp}/station", "$OTHER/station", "'$HOME/station'"):
            with self.subTest(value=value):
                (self.target / ".env").write_text(self.root + f"\nSTATE_DIR={value}\n")
                result = self.run_prep()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("cannot tell where Compose would put that", result.stderr)
        (self.target / ".env").write_text(self.root)
        (self.main / ".env").write_text(self.root + "\nSTEMS_DIR=$STEMS_ROOT/stems\n")
        self.assertNotEqual(self.run_prep().returncode, 0, "main's .env is read the same way")

    # ── an older prep's worktree ───────────────────────────────────────────

    def test_repointing_leaves_the_old_scaffold_and_goes_outside(self):
        station = self.main_station()
        shutil.copyfile(self.main / ".env", self.target / ".env")   # what the old prep did
        scaffold = self.target / "state"
        (scaffold / "logs").mkdir(parents=True)
        (scaffold / "settings.json").write_text('{"from": "old scaffold"}')
        result = self.run_prep()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("named the main checkout's station", result.stdout)
        self.assertIn("left   ./state where it is", result.stdout)
        state = Path(self.own_state())
        self.assertNotIn(self.target.resolve(), [state.resolve(), *state.resolve().parents])
        self.assertNotEqual(state.resolve(), station.resolve())
        self.assertEqual((scaffold / "settings.json").read_text(), '{"from": "old scaffold"}', "left, not deleted")

    def test_a_state_dir_inside_the_worktree_is_kept_and_moved_when_asked(self):
        data = self.target / "data"
        data.mkdir()
        (data / "settings.json").write_text('{"from": "in-tree station"}')
        (self.target / ".env").write_text(self.root + "\nSTATE_DIR=./data\n")
        result = self.run_prep()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("keeps its station inside it", result.stdout)
        self.assertEqual(Path(self.own_state()).resolve(), data.resolve())
        result = self.run_prep("--move-state")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("nothing to move", result.stdout)
        state = Path(self.own_state())
        self.assertFalse(data.exists())
        self.assertEqual((state / "settings.json").read_text(), '{"from": "in-tree station"}')
        self.assertEqual((self.target / ".env").read_text().count("STATE_DIR="), 1)

    # ── --reset-state and --move-state refuse rather than guess ────────────

    def running_on(self, folder):
        self.docker["IDS"].write_text("c0ffee\n")
        self.docker["MOUNTS"].write_text(f"/sub-wave-controller\t{folder}\n/sub-wave-router\t{folder}/router\n")

    def prepped_station(self):
        self.prep()
        state = Path(self.own_state())
        (state / "queue.json").write_text("{}")
        return state

    def test_reset_removes_preps_own_folder_when_nothing_uses_it(self):
        state = self.prepped_station()
        self.docker["IDS"].write_text("other\n")
        self.docker["MOUNTS"].write_text(f"/unrelated\t{self.base / 'elsewhere'}\n")
        result = self.run_prep("--reset-state")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((state / "queue.json").exists())
        self.assertTrue((state / "logs").is_dir())
        self.assertTrue((state / ".prep-worktree-station").is_file(), "the new folder is marked too")

    def test_reset_refuses_while_any_stack_uses_the_folder(self):
        state = self.prepped_station()
        self.running_on(state)
        result = self.run_prep("--reset-state")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("running containers use", result.stderr)
        self.assertIn("sub-wave-controller", result.stderr)
        self.assertTrue((state / "queue.json").exists())

    def test_reset_refuses_when_docker_cannot_be_asked(self):
        state = self.prepped_station()
        for env in ({"FAKE_DOCKER_FAIL": "1"}, {"SUBWAVE_DOCKER": str(self.base / "no-such-docker")}):
            with self.subTest(env=env):
                result = self.run_prep("--reset-state", env=env)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("could not ask docker", result.stderr)
                self.assertTrue((state / "queue.json").exists())

    def test_reset_refuses_a_folder_prep_did_not_make(self):
        chosen = self.base / "chosen-station"
        chosen.mkdir()
        (chosen / "queue.json").write_text("{}")
        (self.target / ".env").write_text(self.root + f"\nSTATE_DIR={chosen}\n")
        result = self.run_prep("--reset-state")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("was not made by prep for this worktree", result.stderr)
        self.assertTrue((chosen / "queue.json").exists())
        # A mark naming another worktree is not this one's either.
        (chosen / ".prep-worktree-station").write_text(f"worktree={self.base / 'another'}\n")
        self.assertNotEqual(self.run_prep("--reset-state").returncode, 0)
        self.assertTrue((chosen / "queue.json").exists())

    def test_move_state_refuses_when_docker_cannot_be_asked_or_a_stack_uses_it(self):
        old = self.old_layout()
        result = self.run_prep("--move-state", env={"FAKE_DOCKER_FAIL": "1"})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not ask docker", result.stderr)
        self.running_on(old)
        result = self.run_prep("--move-state")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("running containers use", result.stderr)
        self.assertEqual((old / "settings.json").read_text(), '{"from": "old worktree station"}')

    # ── files only root can read, and secrets kept private ─────────────────

    @unittest.skipIf(os.geteuid() == 0, "root reads every file")
    def test_files_only_root_can_read_are_skipped_never_read(self):
        station = self.main_station()
        secret = station / "setup-config.json"
        secret.write_text('{"pass": "sentinel-never-printed"}')
        secret.chmod(0o000)
        self.addCleanup(secret.chmod, 0o600)
        voices = station / "voice"
        voices.mkdir()
        (voices / "open.wav").write_text("ok")
        (voices / "locked.wav").write_text("locked")
        (voices / "locked.wav").chmod(0o000)
        self.addCleanup((voices / "locked.wav").chmod, 0o600)
        result = self.run_prep()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        out = result.stdout + result.stderr
        self.assertNotIn("sentinel-never-printed", out)
        state = Path(self.own_state())
        self.assertIn(f'sudo cp -p "{secret}" "{state / "setup-config.json"}"', out)
        self.assertIn(f'sudo mkdir -p "{state / "voice"}" && sudo cp -pR "{voices}/." "{state / "voice"}/"', out)
        self.assertIn("not copied, because only root can read them: setup-config.json voice", out)
        self.assertFalse((state / "setup-config.json").exists())
        self.assertEqual([p.name for p in (state / "voice").iterdir()], [], "a folder is copied whole or not at all")
        self.assertEqual(stat.S_IMODE(secret.stat().st_mode), 0, "main's file is left as it was")
        self.assertEqual((state / "settings.json").read_text(), '{"from": "main station"}', "the rest still copies")

    def test_copied_secrets_stay_private_on_every_run(self):
        station = self.main_station()
        for name in ("settings.json", "setup-config.json", "secrets.env"):
            (station / name).write_text("{}")
            (station / name).chmod(0o644)
        self.prep()   # prep() runs it twice: the rerun's chmod -R must not open them up
        state = Path(self.own_state())
        for name in ("settings.json", "setup-config.json", "secrets.env"):
            self.assertEqual(stat.S_IMODE((state / name).stat().st_mode), 0o600, name)
            self.assertEqual(stat.S_IMODE((station / name).stat().st_mode), 0o644, f"main's {name} unchanged")

    # ── recheck: the printed copy line, resets, markers, ~name, symlinks ──

    @unittest.skipIf(os.geteuid() == 0, "root reads every file")
    def test_the_printed_folder_copy_line_fills_the_scaffold_whether_or_not_it_exists(self):
        station = self.main_station()
        voices = station / "voice"
        voices.mkdir()
        (voices / "a.wav").write_text("a")
        (voices / ".hidden").write_text("dot")
        locked = voices / "locked.wav"
        locked.write_text("locked")
        locked.chmod(0o000)
        self.addCleanup(locked.chmod, 0o600)
        result = self.run_prep()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        line = next(l.strip() for l in result.stdout.splitlines() if "sudo" in l and "voice" in l)
        state = Path(self.own_state())
        self.assertTrue((state / "voice").is_dir(), "prep scaffolded it before the copy was skipped")
        locked.chmod(0o644)   # stand in for root: the same line, without sudo
        command = line.replace("sudo ", "")
        for exists in (True, False):
            with self.subTest(dst_exists=exists):
                shutil.rmtree(state / "voice")
                if exists:
                    (state / "voice").mkdir()
                run = subprocess.run(["bash", "-c", command], capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual(sorted(p.name for p in (state / "voice").iterdir()), [".hidden", "a.wav", "locked.wav"])
                self.assertFalse((state / "voice" / "voice").exists(), "no folder nested inside the scaffold")

    def own_reset_ready(self):
        state = self.prepped_station()
        self.assertTrue((state / ".prep-worktree-station").is_file())
        return state

    @unittest.skipIf(os.geteuid() == 0, "root can delete anything")
    def test_a_reset_root_owned_parts_would_stop_is_refused_up_front(self):
        state = self.own_reset_ready()
        router = state / "router"          # Docker makes this as root; read-only to us stands in
        router.mkdir()
        (router / "config.json").write_text("{}")
        router.chmod(0o555)
        self.addCleanup(lambda: router.exists() and router.chmod(0o755))
        result = self.run_prep("--reset-state")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Nothing was removed", result.stderr)
        self.assertIn(f'sudo rm -rf "{state}"', result.stderr)
        self.assertTrue((state / "queue.json").exists())
        self.assertTrue((state / ".prep-worktree-station").is_file())
        self.assertEqual(self.run_prep().returncode, 0, "a plain prep still runs")
        router.chmod(0o755)
        result = self.run_prep("--reset-state")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((state / "queue.json").exists())
        self.assertFalse(router.exists())

    def test_a_reset_cut_short_keeps_its_marker_so_it_can_be_retried(self):
        state = self.own_reset_ready()
        (state / "stubborn").write_text("cannot be removed")
        tools = self.base / "stubborn-bin"
        tools.mkdir()
        (tools / "rm").write_text(STUBBORN_RM)
        (tools / "rm").chmod(0o755)
        result = self.run_prep("--reset-state", env={"PATH": f"{tools}:{self.env['PATH']}"})
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((state / ".prep-worktree-station").is_file(), "the marker outlives a failed reset")
        self.assertFalse((state / "queue.json").exists())
        self.assertEqual(self.run_prep().returncode, 0, "a plain prep reruns on the part-reset folder")
        result = self.run_prep("--reset-state")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((state / "stubborn").exists())
        self.assertTrue((state / ".prep-worktree-station").is_file())

    def test_a_copied_station_is_not_reset(self):
        state = self.prepped_station()
        copy = self.base / "copied-station"
        subprocess.run(["cp", "-a", str(state), str(copy)], check=True)
        (self.target / ".env").write_text(self.root + f"\nSTATE_DIR={copy}\n")
        result = self.run_prep("--reset-state")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("was not made by prep for this worktree", result.stderr)
        self.assertTrue((copy / "queue.json").exists())

    def test_a_marker_without_its_folders_path_is_not_accepted(self):
        state = self.prepped_station()
        (state / ".prep-worktree-station").write_text(f"worktree={self.target}\n")   # the previous format
        self.assertNotEqual(self.run_prep("--reset-state").returncode, 0)
        self.assertTrue((state / "queue.json").exists())

    def test_a_moved_station_is_marked_with_its_new_path(self):
        old = self.old_layout()
        self.assertEqual(self.run_prep("--move-state").returncode, 0)
        state = Path(self.own_state())
        self.assertIn(f"path={state.resolve()}", (state / ".prep-worktree-station").read_text())
        (state / "queue.json").write_text("{}")
        self.assertEqual(self.run_prep("--reset-state").returncode, 0)
        self.assertFalse((state / "queue.json").exists())

    def compose_source(self, checkout):
        out = self.run_command([
            "docker", "compose", "--project-name", "tilde-check", "--project-directory", str(checkout),
            "--env-file", str(checkout / ".env"), "-f", str(self.target / "docker-compose.dev.yml"),
            "config", "--format", "json",
        ])
        for volume in json.loads(out)["services"]["controller"]["volumes"]:
            if volume["target"] == "/var/sub-wave":
                return volume["source"]

    def test_any_leading_tilde_is_home_as_compose_reads_it(self):
        station = self.base / "home" / "mainstation"
        station.mkdir()
        (station / "settings.json").write_text('{"from": "~mainstation"}')
        (self.main / ".env").write_text(self.root + "\nSTATE_DIR=~mainstation\n")
        self.assertEqual(self.compose_source(self.main), str(station), "what Compose itself mounts")
        shutil.copyfile(self.main / ".env", self.target / ".env")   # an older prep's copy
        result = self.run_prep()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("named the main checkout's station", result.stdout)
        state = Path(self.own_state())
        self.assertNotEqual(state.resolve(), station.resolve())
        self.assertEqual((state / "settings.json").read_text(), '{"from": "~mainstation"}', "mirrored from it")
        self.assertFalse((self.target / "~mainstation").exists())

    def test_a_symlinked_state_dir_is_not_reset(self):
        state = self.prepped_station()
        link = self.base / "station-link"
        link.symlink_to(state)
        (self.target / ".env").write_text(self.root + f"\nSTATE_DIR={link}\n")
        result = self.run_prep("--reset-state")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("is a symlink", result.stderr)
        self.assertTrue(link.is_symlink())
        self.assertTrue((state / "queue.json").exists())

    def test_a_sibling_state_dir_is_not_called_inside_the_worktree(self):
        (self.target / ".env").write_text(self.root + "\nSTATE_DIR=../sibling-station\n")
        result = self.run_prep()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("keeps its station inside it", result.stdout)
        self.assertEqual(Path(self.own_state()).resolve(), (self.base / "sibling-station").resolve())

    def test_web_config_is_scaffolded_only_when_absent(self):
        self.prep(host="100.1.2.3")
        web_env = self.target / "web/.env.local"
        self.assertEqual(web_env.read_text(),
                         "NEXT_PUBLIC_API_URL=http://100.1.2.3:7701\n"
                         "NEXT_PUBLIC_STREAM_URL=http://100.1.2.3:7702/stream.mp3\n")
        (self.main / "web/.env.local").write_text("NEXT_PUBLIC_API_URL=http://copied:7701\n")
        self.prep(host="localhost")
        self.assertIn("100.1.2.3", web_env.read_text())
        web_env.unlink()
        self.prep()
        self.assertEqual(web_env.read_bytes(), (self.main / "web/.env.local").read_bytes())


class RunningStacksTests(unittest.TestCase):
    """running-stacks.sh against a fake `docker` that prints the rows it is given."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="subwave-stacks-test-")
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        docker_env, self.docker = fake_docker(self.base)
        self.env = {"PATH": os.environ["PATH"], "LC_ALL": "C", **docker_env}

    def checkout(self, name):
        directory = self.base / name
        directory.mkdir()
        (directory / "docker-compose.dev.yml").write_text("services: {}\n")
        return directory

    def stack(self, project, directory, names=("sub-wave-controller", "sub-wave-router"), files=None):
        files = files or [Path(directory) / "docker-compose.dev.yml"]
        with self.docker["ROWS"].open("a") as f:
            for name in names:
                f.write(f"{name}|{project}|{directory}|{','.join(map(str, files))}\n")

    def run_stacks(self, target, **env):
        return subprocess.run(["bash", str(STACKS), str(target)], env={**self.env, **env},
                              capture_output=True, text=True)

    def test_nothing_running(self):
        self.docker["ROWS"].write_text("glance|||\n")   # another project's container is not ours
        result = self.run_stacks(self.base)
        self.assertEqual(result.returncode, 0)
        self.assertIn("no SUB/WAVE containers are running", result.stdout)

    def test_this_worktrees_own_stack(self):
        here = self.checkout("worktree")
        self.stack("worktree", here)
        result = self.run_stacks(here)
        self.assertEqual(result.returncode, 0)
        self.assertIn("this worktree's stack is running", result.stdout)

    def test_another_live_checkout_is_stopped_with_its_own_project_and_files(self):
        here, main = self.checkout("worktree"), self.checkout("main")
        extra = main / "docker-compose.analyzer-gpu.yml"
        extra.write_text("services: {}\n")
        self.stack("main", main, files=[main / "docker-compose.dev.yml", extra])
        result = self.run_stacks(here)
        self.assertEqual(result.returncode, 3)
        self.assertIn(f'cd "{main}" && docker compose -p "main" -f "{main}/docker-compose.dev.yml" -f "{extra}" down',
                      result.stdout)
        self.assertNotIn("ORPHANED", result.stdout)
        self.assertNotIn("cannot reach", result.stdout)

    def test_a_stack_whose_checkout_is_gone_is_orphaned(self):
        here = self.checkout("worktree")
        station = self.base / "station"
        station.mkdir()
        self.docker["STATION"].write_text(str(station))
        self.stack("gone", self.base / "deleted-worktree")
        result = self.run_stacks(here)
        self.assertEqual(result.returncode, 4)
        out = result.stdout
        self.assertIn('ORPHANED stack "gone": its checkout', out)
        self.assertIn("no compose file is left to stop it with", out)
        self.assertIn("/backup/export", out)
        self.assertIn("unzip -l subwave-backup.zip library.db", out)
        self.assertIn("Only if it is listed, ask the user before stopping or removing anything", out)
        self.assertIn("docker stop sub-wave-controller sub-wave-router", out)
        self.assertIn("If it is not listed, do NOT stop anything", out)
        self.assertIn(f'[ -e "{station}/library.db" ] || touch "{station}/library.db"', out)
        self.assertIn("leave the stack running", out)

    def test_an_orphan_on_several_stations_names_the_active_ones_library(self):
        here = self.checkout("worktree")
        station = self.base / "station"
        (station / "stations" / "evening").mkdir(parents=True)
        (station / "stations" / "active.json").write_text('{"activeId": "evening"}')
        self.docker["STATION"].write_text(str(station))
        self.stack("gone", self.base / "deleted-worktree")
        out = self.run_stacks(here).stdout
        self.assertIn(f'touch "{station}/stations/evening/library.db"', out)

    def test_a_stack_whose_compose_file_is_gone_is_orphaned(self):
        here, husk = self.checkout("worktree"), self.checkout("husk")
        (husk / "docker-compose.dev.yml").unlink()
        self.stack("husk", husk)
        result = self.run_stacks(here)
        self.assertEqual(result.returncode, 4)
        self.assertIn("its compose file", result.stdout)

    def test_an_orphan_outranks_a_live_stack(self):
        here, main = self.checkout("worktree"), self.checkout("main")
        self.stack("main", main, names=("sub-wave-web",))
        self.stack("gone", self.base / "deleted", names=("sub-wave-controller",))
        self.assertEqual(self.run_stacks(here).returncode, 4)

    def test_a_container_compose_did_not_start_is_its_own_case(self):
        here = self.checkout("worktree")
        self.docker["ROWS"].write_text("sub-wave-controller|||\n")   # started by hand: no compose labels
        result = self.run_stacks(here)
        self.assertEqual(result.returncode, 6, result.stdout + result.stderr)
        self.assertIn("sub-wave-controller", result.stdout)
        self.assertIn("not started by docker compose", result.stdout)
        self.assertNotIn("ORPHANED", result.stdout)
        self.assertNotIn("docker stop", result.stdout)
        self.assertNotIn("docker rm", result.stdout)
        # Beside another checkout's stack it is still the case to ask about.
        self.stack("main", self.checkout("main"), names=("sub-wave-web",))
        self.assertEqual(self.run_stacks(here).returncode, 6)

    def test_a_symlinked_path_to_this_worktree_is_still_this_worktree(self):
        here = self.checkout("worktree")
        link = self.base / "worktree-link"
        link.symlink_to(here)
        self.stack("worktree", link, files=[link / "docker-compose.dev.yml"])
        result = self.run_stacks(here)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("this worktree's stack is running", result.stdout)

    def test_a_docker_that_cannot_answer_is_not_nothing_running(self):
        for env, words in (({"FAKE_DOCKER_FAIL": "1"}, "docker ps failed"),
                           ({"SUBWAVE_DOCKER": str(self.base / "no-such-docker")}, "docker was not found")):
            with self.subTest(env=env):
                result = self.run_stacks(self.base, **env)
                self.assertEqual(result.returncode, 5)
                self.assertIn(words, result.stderr)
                self.assertIn("do not assume nothing is running", result.stderr.replace("Do not", "do not"))


if __name__ == "__main__":
    unittest.main()
