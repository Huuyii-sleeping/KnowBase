import { ConfigService } from '@nestjs/config';
import { OpenAiChatModel } from './openai-chat-model';
import { openAiChatSettings } from './openai-chat-settings';

export class LiteLlmChatModelService extends OpenAiChatModel {
  constructor(config: ConfigService) {
    super(openAiChatSettings(config, 'LITELLM'));
  }
}
