import type { FigureTable } from './data-figure';
import type { StructureFile } from './mol-viewer.js';

export type Attachment = {
  key: string;
  filename: string;
  format: string;
  size?: number;
  rowCount?: number;
};

export type Artifact = {
  id: string;
  type: 'image' | 'table' | 'file' | 'chart';
  kind?: 'scatter' | 'line';
  name: string;
  title?: string;
  count?: number;
  columns?: string[];
  rows?: (string | number | boolean | null)[][];
};

export type State = {
  notebook?: string;
  groups: number[];
  sites: number[];
  view: string;
  analysis?: {
    column?: string;
    groupBy?: string;
    x?: string;
    view?: string;
    filters?: { column: string; op: string; value?: unknown }[];
  };
  research?: { file?: string; selected?: string; id?: string };
};

export type ScopeFilter = {
  label: string;
  column?: string;
  op?: string;
  value?: unknown;
};

export type ScopeInfo = {
  multiple?: boolean;
  sourceCount?: number;
  dataset: string;
  totalRows: number;
  activeRows: number;
  isPreview: boolean;
  filters: ScopeFilter[];
  groupBy?: string;
  valueCol?: string;
  sites?: number[];
};

export type RowsResult = {
  title: string;
  subtitle?: string;
  columns: string[];
  rows: Record<string, unknown>[];
  totalMatched: number;
  truncated?: boolean;
  highlightColumn?: string;
};

export type Summary = {
  count: number;
  mean: number | null;
  median: number | null;
  zeroCount: number;
};

export type Stats = Summary & {
  groups: (Summary & { n: number })[];
  histogram: { lo: number; hi: number; count: number }[];
  byGroupBins?: { n: number; counts: number[] }[];
};

export type Source = 'none' | 'session' | 'environment';

export type Saved = {
  hasWorkspace?: boolean;
  id: string;
  name: string;
  title?: string;
  time: string;
  updatedAt?: string;
  messageCount?: number;
  dataset?: string;
  model?: string;
};

export type ModelChoice = 'llm' | 'web' | 'offline' | 'custom' | 'pro' | 'flash';

export type ModelOption = {
  id: ModelChoice;
  label: string;
  description?: string;
  kind: 'llm' | 'web' | 'offline' | 'custom';
  available: boolean;
  reachable?: boolean;
  hint?: string;
};

export type ProviderInfo = {
  configured: boolean;
  protocol?: 'openai' | 'anthropic';
  baseUrl?: string;
  model?: string;
  label?: string;
  hasApiKey?: boolean;
  apiKeyPreview?: string;
  source?: string;
};

export type LearningStatus = {
  enabled: boolean; automatic: boolean; count: number; uses: number; broken: boolean;
  autoCreate: boolean; skillCount: number; unreadableSkills: number;
};
export type WorkflowStep = { command: string; tools: string[] };
export type Workflow = { id: string; name: string; version: number; uses: number; attachment: boolean; steps: WorkflowStep[] };
export type SkillInfo = { name: string; title: string; description: string; tool: string };

export type Workspace = {
  catalog: SkillInfo[];
  learning: LearningStatus;
  state: State;
  summary?: Stats;
  provider?: ProviderInfo;
  models?: ModelOption[];
  hasHistory?: boolean;
  credentialSource?: Source;
};

export type Call = {
  id?: string;
  tool: string;
  name?: string;
  title: string;
  skill?: string;
  status?: 'ok' | 'error' | 'running';
  durationMs?: number;
  summary?: string;
  args: unknown;
  output?: { markdown?: string; error?: string; [key: string]: unknown };
  result?: unknown;
};

export type LiveStatus = {
  stage: 'thinking' | 'tool' | 'writing';
  label: string;
};

export type Reply = {
  skillCandidate?: { name: string; steps: WorkflowStep[]; count: number };
  createdSkill?: Workflow;
  appliedWorkflow?: Workflow;
  learned?: { id: string; version: number; trigger: string; skill: string; command: string; rule: string; distilled: boolean };
  learning?: LearningStatus;
  appliedSkills?: { id: string; skill: string; version: number; command?: string }[];
  displaySummary?: boolean;
  notice?: string;
  answer: string;
  thinking?: string;
  mode: string;
  trace: Call[];
  usage?: { input: number; output: number; total: number };
  elapsedMs?: number;
  state: State;
  scope?: ScopeInfo;
  summary?: Stats;
  structure?: StructureFile;
  referenceSequence?: string;
  jobId?: string;
  jobStatus?: string;
  table?: FigureTable;
  activeTable?: FigureTable;
  artifacts?: Artifact[];
  rowsResult?: RowsResult;
  preview?: boolean;
  partial?: boolean;
  sourceName?: string;
  resetCamera?: boolean;
};

export type Turn = Partial<Reply> & {
  id?: string;
  text: string;
  scopeAction?: ScopeAction;
  error?: string;
  errorHint?: string;
  errorCode?: string;
  aborted?: boolean;
  time: string;
  elapsedMs?: number;
  before: State;
  localFile?: string;
  offline?: boolean;
  streaming?: boolean;
  submittingJob?: boolean;
  checkingJob?: boolean;
  liveStatus?: LiveStatus;
  liveSteps?: Call[];
};

export type Chat = {
  savedId?: string;
  dirty?: boolean;
  name: string;
  state: State;
  scope?: ScopeInfo;
  summary?: Stats;
  turns: Turn[];
  draft: string;
  attachment?: Attachment;
  attachments?: Attachment[];
  table?: FigureTable;
  requiresAttachment?: boolean;
  expiredAttachments?: string[];
};

export type ScopeAction =
  | { type: 'reset' }
  | { type: 'removeFilter'; index: number; report?: boolean };

export type AskRequestPayload = {
  previousRequestId?: string;
  text: string;
  state: State;
  attachment?: string;
  attachments?: string[];
  history: { role: 'user' | 'assistant'; text: string; offlineTable?: boolean }[];
  useModel: boolean;
  choice: ModelChoice;
  requestId?: string;
  allowWebWithFile?: boolean;
  scopeAction?: ScopeAction;
};

export type EsmfoldSubmitRequest = {
  accession?: string;
  sequence?: string;
  label?: string;
  requestId?: string;
};

export type EsmfoldSubmitResponse = {
  jobId: string;
  status: string;
  accession?: string;
  length?: number;
  referenceSequence?: string;
  answer?: string;
  trace?: Call[];
};
