import { DomainError } from '@resume-studio/domain';
import { MAX_QUESTION_IMAGE_BYTES } from '@resume-studio/services';
import { readFormCapped, readJson, route } from '@/server/api';

/**
 * Consented screenshot import of employer questions (SPEC 12.2).
 *
 * - multipart/form-data { applicationId, consent: "true", file }  -> extracts the wording for confirmation.
 *   Nothing is stored; refused without consent or without a vision-capable default provider.
 * - JSON { applicationId, text } -> stores the confirmed wording through the same pipeline as pasted questions.
 */
export const POST = route(async ({ req, actor, services }) => {
  const type = req.headers.get('content-type') ?? '';
  if (type.startsWith('multipart/form-data')) {
    const len = Number(req.headers.get('content-length') ?? '0');
    if (len > MAX_QUESTION_IMAGE_BYTES + 64 * 1024)
      throw new DomainError('payload_too_large', 'The screenshot is larger than 4 MB.');
    const form = await readFormCapped(req, MAX_QUESTION_IMAGE_BYTES + 64 * 1024);
    const file = form.get('file');
    if (!(file instanceof File)) throw new DomainError('validation_failed', 'Attach a screenshot file.');
    if (file.size > MAX_QUESTION_IMAGE_BYTES)
      throw new DomainError('payload_too_large', 'The screenshot is larger than 4 MB.');
    return services.questionImport.extract(actor, {
      applicationId: String(form.get('applicationId') ?? ''),
      consent: form.get('consent') === 'true',
      mediaType: file.type as never,
      dataBase64: Buffer.from(await file.arrayBuffer()).toString('base64'),
    });
  }
  return services.questionImport.confirm(actor, (await readJson(req)) as never);
});
