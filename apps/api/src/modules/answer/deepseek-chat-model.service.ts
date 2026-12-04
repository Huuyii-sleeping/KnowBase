import { ConfigService } from '@nestjs/config';
import { OpenAiChatModel } from './openai-chat-model';
import { openAiChatSettings } from './openai-chat-settings';

export class DeepSeekChatModelService extends OpenAiChatModel {
  constructor(config: ConfigService) {
    super(openAiChatSettings(config, 'DEEPSEEK'));
  }
}
