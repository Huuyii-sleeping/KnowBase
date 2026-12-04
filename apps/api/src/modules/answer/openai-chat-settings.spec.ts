import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { openAiChatSettings } from './openai-chat-settings';

describe('OpenAI compatible chat settings', () => {
  it('uses separate credentials and defaults without leaking supplied values', () => {
    const settings = openAiChatSettings(
      new ConfigService({
        LITELLM_API_KEY: ' gateway ',
        DEEPSEEK_API_KEY: 'supplier',
      }),
      'LITELLM',
    );
    expect(settings).toMatchObject({
      apiKey: 'gateway',
      model: 'deepseek-flash',
      baseURL: 'http://127.0.0.1:4000/v1',
      gateway: { revision: '1.112.0' },
    });
  });
  it.each([
    '',
    'file:///secret',
    'https://user:secret@example.test',
    'https://example.test?key=secret',
    'https://example.test#secret',
  ])('rejects invalid gateway address: %s', (url) => {
    expect(() =>
      openAiChatSettings(
        new ConfigService({
          LITELLM_API_KEY: 'key',
          LITELLM_BASE_URL: url,
        }),
        'LITELLM',
      ),
    ).toThrow('LITELLM_BASE_URL must be an HTTP(S) URL');
  });
  it('rejects empty model and missing gateway credentials without direct fallback', () => {
    expect(() =>
      openAiChatSettings(
        new ConfigService({ DEEPSEEK_API_KEY: 'secret' }),
        'LITELLM',
      ),
    ).toThrow('LITELLM_API_KEY is required');
    expect(() =>
      openAiChatSettings(
        new ConfigService({
          LITELLM_API_KEY: 'key',
          LITELLM_MODEL: ' ',
        }),
        'LITELLM',
      ),
    ).toThrow('LITELLM_MODEL must not be empty');
  });
});
