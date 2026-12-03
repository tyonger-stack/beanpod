import { correctionOptions } from './index.mjs';

export function registerTranscriptCorrections({ handle, library, savePreferences, invalidate }) {
  handle('library:replaceTranscriptWords', async (id, value) => {
    const options = correctionOptions(value);
    const result = await library.replaceTranscriptWords(id, options);
    for (const changedId of result.changedIds) invalidate(changedId);
    let remembered = false;
    let vocabularyError;
    if (options.remember) {
      try {
        await savePreferences(current => ({
          corrections: [...(current.corrections || []).filter(row => row.from !== options.from), { from: options.from, to: options.to }],
        }));
        remembered = true;
      } catch (error) {
        vocabularyError = error.message;
      }
    }
    return { count: result.count, remembered, recording: result.recording, ...(vocabularyError && { vocabularyError }) };
  });
}
