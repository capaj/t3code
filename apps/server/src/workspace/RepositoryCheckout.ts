import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as VcsProcess from "../vcs/VcsProcess.ts";

export const makeRepositoryCheckoutKind = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcs = yield* VcsProcess.VcsProcess;

  // The scan and create operations own their spans. Probe Git only where there is a marker.
  return Effect.fnUntraced(function* (folder: string) {
    const dotGit = path.join(folder, ".git");
    const metadata = yield* fileSystem.lstat(dotGit).pipe(Effect.option);
    if (Option.isNone(metadata)) return "folder" as const;
    if (
      metadata.value.type !== "Directory" &&
      metadata.value.type !== "File" &&
      metadata.value.type !== "SymbolicLink"
    ) {
      return "other-checkout" as const;
    }

    const probe = yield* vcs
      .run({
        operation: "RepositoryCheckout.probe",
        command: "git",
        args: ["rev-parse", "--is-inside-work-tree", "--show-prefix", "--absolute-git-dir"],
        cwd: folder,
        allowNonZeroExit: true,
        timeoutMs: 5_000,
        maxOutputBytes: 16_384,
      })
      .pipe(Effect.option);
    if (
      Option.isNone(probe) ||
      probe.value.exitCode !== 0 ||
      probe.value.stdoutTruncated ||
      probe.value.stdoutInvalidUtf8
    ) {
      return "other-checkout" as const;
    }

    // At the checkout root --show-prefix contributes an empty line. The rest is one path,
    // which can itself contain newlines.
    const rootPrefix = /^true\r?\n\r?\n/.exec(probe.value.stdout)?.[0];
    if (rootPrefix === undefined) return "other-checkout" as const;
    const gitDir = probe.value.stdout.slice(rootPrefix.length).replace(/\r?\n$/, "");
    if (!path.isAbsolute(gitDir)) return "other-checkout" as const;

    const sharesGitDir = yield* fileSystem
      .exists(path.join(gitDir, "commondir"))
      .pipe(Effect.orElseSucceed(() => true));
    return sharesGitDir ? ("other-checkout" as const) : ("repository" as const);
  });
});
