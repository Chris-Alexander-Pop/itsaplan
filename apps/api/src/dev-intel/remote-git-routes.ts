import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import {
  draftCommitMessage,
  getRemoteGitCommand,
  listBindingRemoteGitCommands,
  pollQueuedRemoteGitCommands,
  queueRemoteGitCommand,
  reportRemoteGitCommandResult,
} from './remote-git';

const bindingParams = t.Object({
  bindingId: t.Numeric(),
});

const commandParams = t.Object({
  commandId: t.Numeric(),
});

const listQuery = t.Object({
  limit: t.Optional(t.Numeric()),
});

const pollQuery = t.Object({
  machineId: t.String({ minLength: 1 }),
});

const queueBody = t.Object({
  action: t.String({ minLength: 1 }),
  payload: t.Optional(t.Record(t.String(), t.Unknown())),
  machineId: t.Optional(t.String({ minLength: 1 })),
});

const draftBody = t.Object({
  diff: t.String(),
  useLlm: t.Optional(t.Boolean()),
});

const resultBody = t.Object({
  status: t.Union([t.Literal('succeeded'), t.Literal('failed'), t.Literal('rejected')]),
  stdout: t.Optional(t.Union([t.String(), t.Null()])),
  stderr: t.Optional(t.Union([t.String(), t.Null()])),
  exitCode: t.Optional(t.Union([t.Integer(), t.Null()])),
});

const RemoteGitCommandSchema = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  repoBindingId: t.Number(),
  projectId: t.Number(),
  machineId: t.String(),
  requestedByUserId: t.String(),
  action: t.String(),
  payload: t.Record(t.String(), t.Unknown()),
  status: t.String(),
  stdout: t.Union([t.String(), t.Null()]),
  stderr: t.Union([t.String(), t.Null()]),
  exitCode: t.Union([t.Number(), t.Null()]),
  createdAt: t.String(),
  completedAt: t.Union([t.String(), t.Null()]),
});

const RemoteGitListResponse = t.Object({
  commands: t.Array(RemoteGitCommandSchema),
});

const CommitDraftResponse = t.Object({
  message: t.String(),
  subject: t.String(),
  body: t.String(),
  filesChanged: t.Number(),
  mode: t.Union([t.Literal('deterministic'), t.Literal('llm')]),
});

const ResultAckResponse = t.Object({
  id: t.Number(),
  status: t.String(),
  completedAt: t.Union([t.String(), t.Null()]),
});

export const remoteGitRoutes = new Elysia({
  name: 'dev-intel-remote-git',
  detail: { tags: ['Dev intel'] },
})
  .use(authContext)
  .post(
    '/dev-intel/bindings/:bindingId/git-actions',
    async ({ params, body, user }) =>
      queueRemoteGitCommand(params.bindingId, requireUser(user).id, body),
    {
      params: bindingParams,
      body: queueBody,
      response: { 200: RemoteGitCommandSchema, ...commonErrors },
      detail: {
        summary: 'Queue an authenticated remote Git action for a repository binding',
        description:
          'Validate an allowlisted remote Git action (diff_preview, commit, push, pull, sync_upstream), persist it as queued, and record an audit log entry.',
      },
    },
  )
  .get(
    '/dev-intel/bindings/:bindingId/git-actions',
    async ({ params, query, user }) =>
      listBindingRemoteGitCommands(params.bindingId, requireUser(user).id, query.limit),
    {
      params: bindingParams,
      query: listQuery,
      response: { 200: RemoteGitListResponse, ...commonErrors },
      detail: {
        summary: 'List recent remote Git actions for a repository binding',
        description: 'Return recent queued, running, and completed remote Git commands and outputs.',
      },
    },
  )
  .get(
    '/dev-intel/git-actions/:commandId',
    async ({ params, user }) => getRemoteGitCommand(params.commandId, requireUser(user).id),
    {
      params: commandParams,
      response: { 200: RemoteGitCommandSchema, ...commonErrors },
      detail: {
        summary: 'Get status and output for a remote Git command',
        description: 'Poll a single remote Git command by id.',
      },
    },
  )
  .post(
    '/dev-intel/bindings/:bindingId/git-actions/draft-commit-message',
    async ({ params, body, user }) =>
      draftCommitMessage(params.bindingId, requireUser(user).id, body),
    {
      params: bindingParams,
      body: draftBody,
      response: { 200: CommitDraftResponse, ...commonErrors },
      detail: {
        summary: 'Draft a conventional commit message from a diff preview',
        description:
          'Deterministically synthesize a conventional commit message from a git diff, with optional LLM polish when configured.',
      },
    },
  )
  .get(
    '/beads/remote-git/poll',
    async ({ query, user }) => pollQueuedRemoteGitCommands(query.machineId, requireUser(user).id),
    {
      query: pollQuery,
      response: { 200: RemoteGitListResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'Poll queued remote Git commands for a local daemon machine',
        description:
          'Atomically claim and return queued commands for accessible bindings registered on machineId.',
      },
    },
  )
  .post(
    '/beads/remote-git/:commandId/result',
    async ({ params, body, user }) =>
      reportRemoteGitCommandResult(params.commandId, requireUser(user).id, body),
    {
      params: commandParams,
      body: resultBody,
      response: { 200: ResultAckResponse, ...commonErrors },
      detail: {
        summary: 'Report execution result for a remote Git command',
        description: 'Store stdout, stderr, exit code, and completion status and emit an audit log event.',
      },
    },
  );
