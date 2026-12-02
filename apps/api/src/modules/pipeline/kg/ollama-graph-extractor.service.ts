import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatOllama } from '@langchain/ollama';
import {
  GraphExtractionProvider,
  GraphExtractionParseError,
  RawGraphExtraction,
} from './graph-extractor.types';
import { TABLE_LOCATION_MENTION_POLICY } from './table-location-mentions';

const EXTRACTION_PROMPT = `你是企业知识图谱抽取器。请从下面的 Markdown 文本中抽取明确出现的实体和实体之间的关系。

只输出 JSON，不要输出 Markdown 代码块、解释或其他文字，格式必须是：
{"entities":[{"name":"实体名称","type":"实体类型"}],"relations":[{"source":"源实体名称","target":"目标实体名称","type":"关系类型"}]}

要求：
1. 只抽取原文明确提到的信息，不要推测。
2. 实体名称使用原文中的完整名称，实体类型使用简短中文名，例如“人”“组织”“产品”“技术”“地点”。
3. relation 的 source 和 target 必须与 entities 中的 name 完全一致。
4. 没有实体或关系时返回空数组。

Markdown 文本：
`;

const textField = { type: 'string' } as const;

const graphResponseSchema = {
  type: 'object',
  properties: {
    entities: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: textField, type: textField },
        required: ['name', 'type'],
        additionalProperties: false,
      },
    },
    relations: {
      type: 'array',
      items: {
        type: 'object',
        properties: { source: textField, target: textField, type: textField },
        required: ['source', 'target', 'type'],
        additionalProperties: false,
      },
    },
  },
  required: ['entities', 'relations'],
  additionalProperties: false,
};

@Injectable()
export class OllamaGraphExtractorService implements GraphExtractionProvider {
  private readonly model: ChatOllama;
  readonly fingerprint?: string;

  constructor(config: ConfigService) {
    const revision = config.get<string>('OLLAMA_KG_MODEL_REVISION', '').trim();
    if (revision)
      this.fingerprint = createHash('sha256')
        .update(
          JSON.stringify([
            config.get('OLLAMA_BASE_URL', 'http://localhost:11434'),
            config.get('OLLAMA_KG_MODEL', 'qwen2.5:0.5b'),
            revision,
            Number(config.get('OLLAMA_KG_TEMPERATURE', '0')),
            Number(config.get('OLLAMA_KG_SEED', '42')),
            EXTRACTION_PROMPT,
            graphResponseSchema,
            'graph-normalization-v1',
            TABLE_LOCATION_MENTION_POLICY,
          ]),
        )
        .digest('hex');
    this.model = new ChatOllama({
      baseUrl: config.get<string>('OLLAMA_BASE_URL', 'http://localhost:11434'),
      model: config.get<string>('OLLAMA_KG_MODEL', 'qwen2.5:0.5b'),
      temperature: Number(config.get<string>('OLLAMA_KG_TEMPERATURE', '0')),
      seed: Number(config.get<string>('OLLAMA_KG_SEED', '42')),
      format: graphResponseSchema,
    });
  }

  async extract(markdownChunk: string): Promise<RawGraphExtraction> {
    const response = await this.model.invoke(
      `${EXTRACTION_PROMPT}${markdownChunk}`,
    );
    if (response.response_metadata?.done_reason === 'length')
      throw new GraphExtractionParseError(
        'graph extraction response ended at the output limit',
      );
    return this.parseResponse(this.toText(response.content));
  }

  private parseResponse(text: string): RawGraphExtraction {
    const json = this.extractJson(text);
    if (!json) {
      throw new GraphExtractionParseError(
        'graph extraction response did not contain a JSON object',
      );
    }

    let parsed: { entities?: unknown; relations?: unknown };
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new GraphExtractionParseError(
        'graph extraction response contained malformed JSON',
      );
    }
    if (!Array.isArray(parsed.entities) || !Array.isArray(parsed.relations))
      throw new GraphExtractionParseError(
        'graph extraction response lacked entities or relations arrays',
      );
    return {
      entities: this.parseEntities(parsed.entities),
      relations: this.parseRelations(parsed.relations),
    };
  }

  private parseEntities(value: unknown[]) {
    return value
      .filter(
        (entity): entity is Record<string, unknown> =>
          Boolean(entity) && typeof entity === 'object',
      )
      .map((entity) => ({
        name: this.clean(entity.name),
        type: this.clean(entity.type) || '未知',
      }))
      .filter((entity) => entity.name);
  }

  private parseRelations(value: unknown[]) {
    return value
      .filter(
        (relation): relation is Record<string, unknown> =>
          Boolean(relation) && typeof relation === 'object',
      )
      .map((relation) => ({
        source: this.clean(relation.source),
        target: this.clean(relation.target),
        type: this.clean(relation.type) || '相关',
      }))
      .filter(
        (relation) =>
          relation.source &&
          relation.target &&
          relation.source !== relation.target,
      );
  }

  private extractJson(text: string): string | null {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    return start >= 0 && end > start ? text.slice(start, end + 1) : null;
  }

  private clean(value: unknown): string {
    return typeof value === 'string' ? value.trim().slice(0, 255) : '';
  }

  private toText(content: unknown): string {
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
      return content
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part && typeof part === 'object' && 'text' in part) {
            return String((part as { text: unknown }).text);
          }
          return '';
        })
        .join('')
        .trim();
    }
    return content ? String(content).trim() : '';
  }
}
