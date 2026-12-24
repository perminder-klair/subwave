"""Run with python3 prep-worktree.test.py; requires Git, Bash and Docker Compose.

Uses actual prep and Compose parsing in temporary Git worktrees, without starting
containers or reading any operator configuration. running-stacks.sh is driven by a
fake `docker` on PATH, so no container is listed or touched either.
"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("prep-worktree.sh")
STACKS = Path(__file__).with_name("running-stacks.sh")
REPO = SCRIPT.parents[4]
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
        self.bin = self.base / "bin"
        self.bin.mkdir()
        self.rows = self.base / "rows.tsv"
        self.rows.write_text("")
        fake = self.bin / "docker"
        fake.write_text('#!/bin/sh\n[ -n "$FAKE_DOCKER_FAIL" ] && exit 1\ncat "$FAKE_DOCKER_ROWS"\n')
        fake.chmod(0o755)
        self.env = {"PATH": f"{self.bin}:{os.environ['PATH']}", "FAKE_DOCKER_ROWS": str(self.rows), "LC_ALL": "C"}

    def checkout(self, name):
        directory = self.base / name
        directory.mkdir()
        (directory / "docker-compose.dev.yml").write_text("services: {}\n")
        return directory

    def stack(self, project, directory, names=("sub-wave-controller", "sub-wave-router")):
        compose = Path(directory) / "docker-compose.dev.yml"
        with self.rows.open("a") as f:
            for name in names:
                f.write(f"{name}\t{project}\t{directory}\t{compose}\n")

    def run_stacks(self, target, **env):
        return subprocess.run(["bash", str(STACKS), str(target)], env={**self.env, **env},
                              capture_output=True, text=True)

    def test_nothing_running(self):
        (self.rows).write_text("glance\t\t\t\n")   # another project's container is not ours
        result = self.run_stacks(self.base)
        self.assertEqual(result.returncode, 0)
        self.assertIn("no SUB/WAVE containers are running", result.stdout)

    def test_this_worktrees_own_stack(self):
        here = self.checkout("worktree")
        self.stack("worktree", here)
        result = self.run_stacks(here)
        self.assertEqual(result.returncode, 0)
        self.assertIn("this worktree's stack is running", result.stdout)

    def test_another_live_checkout_is_stopped_from_there(self):
        here, main = self.checkout("worktree"), self.checkout("main")
        self.stack("main", main)
        result = self.run_stacks(here)
        self.assertEqual(result.returncode, 3)
        self.assertIn(f'cd "{main}" && docker compose -f "{main}/docker-compose.dev.yml" down', result.stdout)
        self.assertNotIn("ORPHANED", result.stdout)

    def test_a_stack_whose_checkout_is_gone_is_orphaned(self):
        here = self.checkout("worktree")
        self.stack("gone", self.base / "deleted-worktree")
        result = self.run_stacks(here)
        self.assertEqual(result.returncode, 4)
        out = result.stdout
        self.assertIn('ORPHANED stack "gone": its checkout', out)
        self.assertIn("cannot stop these containers", out)
        self.assertIn("/backup/export", out)
        self.assertIn("ask the user before removing anything", out)
        self.assertIn("docker stop sub-wave-controller sub-wave-router", out)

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

    def test_a_docker_that_cannot_answer_checks_nothing(self):
        result = self.run_stacks(self.base, FAKE_DOCKER_FAIL="1")
        self.assertEqual(result.returncode, 0)
        self.assertIn("Nothing was checked", result.stderr)


if __name__ == "__main__":
    unittest.main()
