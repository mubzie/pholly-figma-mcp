export type JsonObject = Record<string, unknown>;

export interface BridgeRequest {
  id: string;
  method: string;
  fileKey?: string;
  params?: JsonObject;
}

export interface BridgeResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string; details?: unknown };
}

export interface ConnectedFile {
  fileKey: string;
  name: string;
  pageId?: string;
  pageName?: string;
  editorType?: string;
  connectedAt: number;
}

export type AgentEvent =
  | { kind: 'text-delta'; text: string }
  | { kind: 'tool-start'; callId: string; name: string; arguments: unknown }
  | { kind: 'tool-result'; callId: string; name: string; ok: boolean; summary: string }
  | { kind: 'done'; text: string }
  | { kind: 'stopped' }
  | { kind: 'error'; code: string; message: string };

export interface AgentSelection {
  count: number;
  nodeIds: string[];
  truncated?: boolean;
  pageId?: string;
}

export interface AgentPromptMessage {
  type: 'prompt';
  id: string;
  text: string;
  selection?: AgentSelection;
}

export interface AgentCancelMessage {
  type: 'prompt-cancel';
  id: string;
}

export interface AgentResetMessage {
  type: 'prompt-reset';
}

export interface AgentInfoMessage {
  type: 'agent-info';
  configured: boolean;
  model?: string;
}

export interface AgentEventMessage {
  type: 'agent';
  id: string;
  event: AgentEvent;
}

export interface DesignNode {
  id?: string;
  key?: string;
  type: 'FRAME' | 'TEXT' | 'RECTANGLE' | 'ELLIPSE' | 'LINE';
  name?: string;
  content?: string;
  componentId?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  opacity?: number;
  visible?: boolean;
  cornerRadius?: number;
  fills?: unknown[];
  strokes?: unknown[];
  effects?: unknown[];
  text?: JsonObject;
  layout?: JsonObject;
  children?: DesignNode[];
}

export const PROTOCOL_VERSION = 1;
