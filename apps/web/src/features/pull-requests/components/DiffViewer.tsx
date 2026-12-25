'use client';

import { useMemo, useState } from 'react';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileCode2Icon,
  FileMinusIcon,
  FilePlus2Icon,
  MessageSquareIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { PullRequestComment, PullRequestFile } from '../types';

interface ParsedDiffLine {
  kind: 'hunk' | 'add' | 'del' | 'context' | 'meta';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function parsePatchLines(patch: string): ParsedDiffLine[] {
  const lines = patch.split('\n');
  const parsed: ParsedDiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;

  for (const raw of lines) {
    if (raw.startsWith('@@')) {
      const match = raw.match(HUNK_HEADER_RE);
      if (match) {
        oldNum = Number(match[1]);
        newNum = Number(match[2]);
      }
      parsed.push({ kind: 'hunk', oldLine: null, newLine: null, text: raw });
      continue;
    }
    if (raw.startsWith('+')) {
      parsed.push({ kind: 'add', oldLine: null, newLine: newNum++, text: raw });
      continue;
    }
    if (raw.startsWith('-')) {
      parsed.push({ kind: 'del', oldLine: oldNum++, newLine: null, text: raw });
      continue;
    }
    if (raw.startsWith('\\')) {
      parsed.push({ kind: 'meta', oldLine: null, newLine: null, text: raw });
      continue;
    }
    parsed.push({ kind: 'context', oldLine: oldNum++, newLine: newNum++, text: raw });
  }
  return parsed;
}

function FileStatusIcon({ status }: { status: PullRequestFile['status'] }) {
  if (status === 'added') return <FilePlus2Icon className="size-3.5 text-emerald-600 dark:text-emerald-400" />;
  if (status === 'removed') return <FileMinusIcon className="size-3.5 text-destructive" />;
  return <FileCode2Icon className="size-3.5 text-muted-foreground" />;
}

function DiffFileCard({
  file,
  comments,
  defaultExpanded,
}: {
  file: PullRequestFile;
  comments: PullRequestComment[];
  defaultExpanded: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const parsedLines = useMemo(() => (file.patch ? parsePatchLines(file.patch) : []), [file.patch]);

  const commentsByLine = useMemo(() => {
    const map = new Map<number, PullRequestComment[]>();
    for (const comment of comments) {
      if (comment.line == null) continue;
      const list = map.get(comment.line) ?? [];
      list.push(comment);
      map.set(comment.line, list);
    }
    return map;
  }, [comments]);

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center gap-2 bg-muted/40 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/70"
      >
        {expanded ? (
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <FileStatusIcon status={file.status} />
        <span className="min-w-0 flex-1 truncate font-mono font-medium text-foreground">
          {file.previousFilename ? `${file.previousFilename} → ${file.filename}` : file.filename}
        </span>
        {comments.length > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-400">
            <MessageSquareIcon className="size-2.5" />
            {comments.length}
          </span>
        )}
        <span className="shrink-0 font-mono text-[11px] tabular-nums">
          <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>{' '}
          <span className="text-destructive">-{file.deletions}</span>
        </span>
      </button>

      {expanded && (
        <div className="overflow-x-auto border-t border-border">
          {!file.patch ? (
            <div className="px-4 py-3 text-xs text-muted-foreground">
              Binary file or diff content unavailable.
            </div>
          ) : (
            <table className="w-full border-collapse font-mono text-[12px] leading-5">
              <tbody>
                {parsedLines.map((line, idx) => {
                  const lineComments =
                    line.newLine != null ? commentsByLine.get(line.newLine) : undefined;
                  return (
                    <LineGroup
                      key={`${file.filename}-${idx}`}
                      line={line}
                      comments={lineComments}
                    />
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

function LineGroup({
  line,
  comments,
}: {
  line: ParsedDiffLine;
  comments?: PullRequestComment[];
}) {
  const rowClass =
    line.kind === 'add'
      ? 'bg-emerald-500/10 dark:bg-emerald-500/15'
      : line.kind === 'del'
        ? 'bg-rose-500/10 dark:bg-rose-500/15'
        : line.kind === 'hunk'
          ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
          : line.kind === 'meta'
            ? 'bg-muted/40 text-muted-foreground italic'
            : '';

  const textClass =
    line.kind === 'add'
      ? 'text-emerald-950 dark:text-emerald-100'
      : line.kind === 'del'
        ? 'text-rose-950 dark:text-rose-100'
        : line.kind === 'hunk'
          ? 'text-sky-700 dark:text-sky-300'
          : 'text-foreground';

  return (
    <>
      <tr className={rowClass}>
        <td className="w-10 select-none border-r border-border/50 px-2 text-right text-[11px] tabular-nums text-muted-foreground/70">
          {line.oldLine ?? ''}
        </td>
        <td className="w-10 select-none border-r border-border/50 px-2 text-right text-[11px] tabular-nums text-muted-foreground/70">
          {line.newLine ?? ''}
        </td>
        <td className={cn('whitespace-pre px-3 py-0', textClass)}>{line.text || ' '}</td>
      </tr>
      {comments?.map((comment) => (
        <tr key={comment.id} className="bg-muted/30">
          <td colSpan={3} className="border-y border-border px-4 py-2 font-sans text-xs">
            <div className="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="font-semibold text-foreground">{comment.author.login}</span>
              <span>commented on line {comment.line}</span>
            </div>
            <div className="whitespace-pre-wrap text-foreground">{comment.body}</div>
          </td>
        </tr>
      ))}
    </>
  );
}

export function DiffViewer({
  files,
  comments = [],
}: {
  files: PullRequestFile[];
  comments?: PullRequestComment[];
}) {
  const inlineComments = useMemo(
    () => comments.filter((c) => c.kind === 'review_comment' && c.path),
    [comments],
  );

  if (files.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
        No changed files reported for this pull request.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {files.map((file, idx) => (
        <DiffFileCard
          key={file.filename}
          file={file}
          comments={inlineComments.filter((c) => c.path === file.filename)}
          defaultExpanded={idx < 8 || file.additions + file.deletions < 120}
        />
      ))}
    </div>
  );
}
