import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

export const repositoryCheckoutKind = Effect.fn("WorkspaceFolders.repositoryCheckoutKind")(
  function* (folder: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dotGit = path.join(folder, ".git");
    const metadata = yield* fileSystem.stat(dotGit).pipe(Effect.option);
    if (Option.isNone(metadata)) return "folder" as const;

    let gitDir = dotGit;
    if (metadata.value.type !== "Directory") {
      // A gitfile can point to either a separate Git directory or a linked worktree.
      if (metadata.value.type !== "File" || metadata.value.size > 65_536) {
        return "other-checkout" as const;
      }
      const gitfile = yield* fileSystem.readFileString(dotGit).pipe(Effect.orElseSucceed(() => ""));
      const target = gitfile.startsWith("gitdir: ") ? gitfile.slice(8).replace(/[\r\n]+$/, "") : "";
      if (!target || target.includes("\0")) return "other-checkout" as const;
      gitDir = path.resolve(folder, target);
    }

    const sharesGitDir = yield* fileSystem
      .exists(path.join(gitDir, "commondir"))
      .pipe(Effect.orElseSucceed(() => true));
    if (sharesGitDir) return "other-checkout" as const;

    const head = yield* fileSystem.stat(path.join(gitDir, "HEAD")).pipe(Effect.option);
    return Option.isSome(head) && head.value.type === "File"
      ? ("repository" as const)
      : ("other-checkout" as const);
  },
);
