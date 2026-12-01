import type { Actor, MCP_SCOPES, Services } from '@resume-studio/services';
import type { z } from 'zod';

export type McpScopeName = (typeof MCP_SCOPES)[number];

export interface ToolCtx {
  actor: Actor;
  services: Services;
}

export interface ToolDef<S extends z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  /** The tool is listed and callable with any one of these scopes. */
  scope: McpScopeName | readonly McpScopeName[];
  /** True for tools that never create or change anything. */
  readOnly: boolean;
  input: S;
  run(ctx: ToolCtx, args: z.infer<z.ZodObject<S>>): Promise<unknown>;
}

export function def<S extends z.ZodRawShape>(d: ToolDef<S>): ToolDef<S> {
  return d;
}
