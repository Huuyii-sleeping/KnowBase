import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatModelProvider } from './chat-model.types';
import { DeepSeekChatModelService } from './deepseek-chat-model.service';
import { OllamaChatModelService } from './ollama-chat-model.service';
import { LiteLlmChatModelService } from './litellm-chat-model.service';

@Injectable()
export class ChatModelService implements ChatModelProvider {
  readonly modelName: string;
  private readonly provider:
    | DeepSeekChatModelService
    | LiteLlmChatModelService
    | OllamaChatModelService;

  constructor(config: ConfigService) {
    const provider = config
      .get<string>('CHAT_MODEL_PROVIDER', 'litellm')
      .trim()
      .toLowerCase();
    if (provider === 'deepseek')
      this.provider = new DeepSeekChatModelService(config);
    else if (provider === 'litellm')
      this.provider = new LiteLlmChatModelService(config);
    else if (provider === 'ollama')
      this.provider = new OllamaChatModelService(config);
    else
      throw new Error(
        'CHAT_MODEL_PROVIDER must be deepseek, litellm or ollama',
      );
    this.modelName = this.provider.modelName;
  }

  generate(prompt: string): Promise<string> {
    return this.provider.generate(prompt);
  }
}
