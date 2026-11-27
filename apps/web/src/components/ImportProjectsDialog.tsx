import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  buildRepositoryImportTree,
  type RepositoryImportFolder,
  resolveAddProjectPath,
} from "@t3tools/client-runtime/operations/projects";
import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, FolderGit2Icon, FolderIcon, SearchIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { newProjectId } from "../lib/utils";
import { useProjects } from "../state/entities";
import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { MiddleTruncate } from "./ui/middle-truncate";
import { ScrollArea } from "./ui/scroll-area";
import { toastManager } from "./ui/toast";
import { stackedThreadToast } from "./ui/toastHelpers";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

export interface ImportProjectsTarget {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly initialPath: string;
  readonly platform: string;
  readonly currentProjectCwd: string | null;
}

interface ImportFolderProps {
  readonly node: RepositoryImportFolder;
  readonly selected: ReadonlySet<string>;
  readonly available: ReadonlySet<string>;
  readonly failures: ReadonlyMap<string, string>;
  readonly disabled: boolean;
  readonly onCheckedChange: (paths: ReadonlyArray<string>, checked: boolean) => void;
}

function ImportFolderRow(props: ImportFolderProps) {
  const { node } = props;
  const gt = useGT();
  const labelId = useId();
  const selectable = node.paths.filter((path) => props.available.has(path));
  const selectedCount = selectable.filter((path) => props.selected.has(path)).length;
  const isRepository = node.repository !== null;
  const error = node.repository ? props.failures.get(node.repository.path) : undefined;
  const Icon = isRepository ? FolderGit2Icon : FolderIcon;

  return (
    <li>
      <Collapsible defaultOpen>
        <div className="flex min-h-9 min-w-0 items-center gap-2 rounded-md px-2 hover:bg-muted/70">
          {isRepository ? (
            <span className="w-6 shrink-0" />
          ) : (
            <CollapsibleTrigger
              aria-label={gt("Expand or collapse {folder}", { folder: node.name })}
              render={<Button variant="ghost-muted" size="icon-xs" />}
              className="group"
            >
              <ChevronRightIcon className="group-data-panel-open:rotate-90" />
            </CollapsibleTrigger>
          )}
          <label className="flex min-w-0 flex-1 items-center gap-2 py-1.5 has-[input:enabled]:cursor-pointer">
            <Checkbox
              aria-labelledby={labelId}
              checked={selectable.length > 0 && selectedCount === selectable.length}
              indeterminate={selectedCount > 0 && selectedCount < selectable.length}
              disabled={props.disabled || selectable.length === 0}
              onCheckedChange={(checked) => props.onCheckedChange(selectable, checked)}
            />
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span id={labelId} className="truncate text-sm">
                {node.name}
              </span>
              {error ? (
                <span className="wrap-anywhere text-xs text-destructive">{error}</span>
              ) : null}
            </span>
          </label>
          {isRepository && selectable.length === 0 ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              <T>Already added</T>
            </span>
          ) : null}
        </div>
        {isRepository ? null : (
          <CollapsiblePanel animate={false}>
            <ul className="ms-5 border-s border-border/70 ps-2">
              {node.children.map((child) => (
                <ImportFolderRow key={child.name} {...props} node={child} />
              ))}
            </ul>
          </CollapsiblePanel>
        )}
      </Collapsible>
    </li>
  );
}

export function ImportProjectsDialog({
  target,
  onClose,
}: {
  readonly target: ImportProjectsTarget;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const pathId = useId();
  const { environmentId } = target;
  const fileAccess = useFilesystemReadAccess(environmentId, messages);
  const canCreate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const projects = useProjects();
  const [pathInput, setPathInput] = useState(target.initialPath);
  const [requestedPath, setRequestedPath] = useState<string | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const importing = useRef(false);
  const isImporting = progress !== null;
  const scan = useEnvironmentQuery(
    requestedPath === null || !fileAccess.canReadFiles
      ? null
      : filesystemEnvironment.scanRepositories({
          environmentId,
          input: { workspaceRoot: requestedPath },
        }),
    messages,
  );
  const result = scan.error === null ? scan.data : null;
  const repositories = result?.repositories ?? [];
  const tree = buildRepositoryImportTree(repositories);
  const existing = new Set(
    projects
      .filter((project) => project.environmentId === environmentId)
      .map((project) => normalizeProjectPathForComparison(project.workspaceRoot)),
  );
  const available = new Set(
    repositories
      .map((repository) => repository.path)
      .filter((path) => !added.has(path) && !existing.has(normalizeProjectPathForComparison(path))),
  );
  const toAdd = repositories.filter(
    (repository) => selected.has(repository.path) && available.has(repository.path),
  );
  const canAdd = canCreate && fileAccess.canReadFiles && !scan.isPending && !isImporting;

  const toggle = (paths: ReadonlyArray<string>, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const path of paths) {
        if (checked) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  };

  const scanPath = () => {
    if (importing.current || !fileAccess.canReadFiles) return;
    const resolved = resolveAddProjectPath({ ...target, rawPath: pathInput }, messages);
    if (!resolved.ok) {
      setPathError(resolved.error);
      return;
    }
    setPathError(null);
    setFailures(new Map());
    setSelected(new Set());
    if (requestedPath === resolved.path) scan.refresh();
    else setRequestedPath(resolved.path);
  };

  const addProjects = async () => {
    if (!canAdd || toAdd.length === 0 || importing.current) return;
    importing.current = true;
    setProgress({ done: 0, total: toAdd.length });
    setFailures(new Map());
    const completed: string[] = [];
    const failed = new Map<string, string>();
    for (const repository of toAdd) {
      const outcome = await createProject({
        environmentId,
        input: {
          projectId: newProjectId(),
          title: repository.name,
          workspaceRoot: repository.path,
          requireIndependentCheckout: true,
        },
      });
      if (outcome._tag === "Failure") {
        failed.set(
          repository.path,
          thrownErrorMessage(squashAtomCommandFailure(outcome), messages) ??
            gt("Failed to add project"),
        );
      } else {
        completed.push(repository.path);
      }
      setProgress({ done: completed.length + failed.size, total: toAdd.length });
    }
    setAdded((paths) => new Set([...paths, ...completed]));
    setSelected(new Set(failed.keys()));
    setFailures(failed);
    setProgress(null);
    importing.current = false;
    if (completed.length > 0) {
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt("{count, plural, one {Added {count} project} other {Added {count} projects}}", {
            count: completed.length,
          }),
        }),
      );
    }
    if (failed.size === 0) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !importing.current) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-2xl" showCloseButton={!isImporting}>
        <DialogHeader>
          <DialogTitle>
            <T>Import repositories</T>
          </DialogTitle>
          <DialogDescription>
            {gt(
              "Choose a folder on {environment} to find Git repositories. Linked worktrees are skipped.",
              {
                environment: target.environmentLabel,
              },
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              scanPath();
            }}
          >
            <Label htmlFor={pathId}>
              <T>Parent folder</T>
            </Label>
            <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <Input
                  id={pathId}
                  value={pathInput}
                  spellCheck={false}
                  aria-invalid={pathError !== null}
                  disabled={isImporting}
                  onChange={(event) => {
                    setPathInput(event.target.value);
                    setRequestedPath(null);
                    setPathError(null);
                  }}
                />
              </div>
              <Button
                type="submit"
                variant="outline"
                disabled={!fileAccess.canReadFiles || scan.isPending || isImporting}
              >
                <SearchIcon />
                <T>Scan</T>
              </Button>
            </div>
          </form>
          {fileAccess.error || pathError || scan.error ? (
            <p role="alert" className="wrap-anywhere text-sm text-destructive">
              {fileAccess.error ?? pathError ?? scan.error}
            </p>
          ) : null}
          {fileAccess.canReadFiles && !canCreate ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>This connection cannot add projects.</T>
            </p>
          ) : null}
          {scan.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>Scanning for repositories…</T>
            </p>
          ) : null}
          {result?.truncated ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>Scan limit reached. Scan a specific subfolder to see more repositories.</T>
            </p>
          ) : null}
          {result !== null && repositories.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              <T>No Git repositories found.</T>
            </p>
          ) : null}
          {result !== null && tree.length > 0 ? (
            <section className="overflow-hidden rounded-lg border border-border">
              <div className="flex min-h-10 items-center gap-2 border-b border-border bg-muted/50 ps-3 pe-1.5">
                <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <Tooltip>
                  <TooltipTrigger render={<span className="min-w-0 flex-1 font-mono text-xs" />}>
                    <MiddleTruncate value={result.workspaceRoot} showTitle={false} />
                  </TooltipTrigger>
                  <TooltipPopup>{result.workspaceRoot}</TooltipPopup>
                </Tooltip>
                <Button
                  variant="ghost-muted"
                  size="xs"
                  disabled={isImporting || toAdd.length === available.size}
                  onClick={() => setSelected(new Set(available))}
                >
                  <T>Select all</T>
                </Button>
                <Button
                  variant="ghost-muted"
                  size="xs"
                  disabled={isImporting || toAdd.length === 0}
                  onClick={() => setSelected(new Set())}
                >
                  <T>Select none</T>
                </Button>
              </div>
              <ScrollArea scrollFade className="max-h-80">
                <ul className="min-w-0 space-y-0.5 p-1.5">
                  {tree.map((node) => (
                    <ImportFolderRow
                      key={node.name}
                      node={node}
                      selected={selected}
                      available={available}
                      failures={failures}
                      disabled={isImporting}
                      onCheckedChange={toggle}
                    />
                  ))}
                </ul>
              </ScrollArea>
            </section>
          ) : null}
        </DialogPanel>
        <DialogFooter className="sm:items-center">
          <span role="status" className="text-sm text-muted-foreground sm:me-auto">
            {progress
              ? gt("Adding {done} of {total}…", progress)
              : failures.size > 0
                ? gt(
                    "{count, plural, one {{count} project could not be added} other {{count} projects could not be added}}",
                    { count: failures.size },
                  )
                : gt("{count} selected", { count: toAdd.length })}
          </span>
          <Button variant="outline" disabled={isImporting} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!canAdd || toAdd.length === 0} onClick={() => void addProjects()}>
            {gt(
              "{count, plural, =0 {Add projects} one {Add {count} project} other {Add {count} projects}}",
              { count: toAdd.length },
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
