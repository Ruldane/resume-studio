import { PresetInput } from '@resume-studio/services';
import { readJson, route } from '@/server/api';

/** Design presets of the workspace (full ResumeStyle tokens, never content). */
export const GET = route(async ({ actor, services }) => ({
  items: await services.design.listPresets(actor),
}));

export const POST = route(async ({ req, actor, services }) =>
  services.design.savePreset(actor, PresetInput.parse(await readJson(req))),
);
