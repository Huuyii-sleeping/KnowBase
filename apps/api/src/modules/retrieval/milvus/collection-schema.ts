import { DataType } from '@zilliz/milvus2-sdk-node';
export const SHADOW_FIELDS = [
  'id',
  'document_id',
  'version',
  'content_id',
  'generation',
  'physical_id',
  'logical_id',
  'chunk_index',
  'content',
  'content_hash',
  'space_id',
  'embedding',
];
export function shadowSchema(
  name: string,
  dimensions: number,
  spaceId: string,
  kind: 'shadow' | 'vector' = 'shadow',
) {
  if (
    !(
      kind === 'shadow'
        ? /^kb_shadow_[a-f0-9]{32}$/
        : /^kb_vector_[a-f0-9]{32}$/
    ).test(name) ||
    !/^[a-f0-9]{64}$/.test(spaceId) ||
    !Number.isSafeInteger(dimensions) ||
    dimensions < 2 ||
    dimensions > 32768
  )
    throw new Error('Invalid shadow collection configuration');
  const varchar = (field: string, length: number) => ({
    name: field,
    data_type: DataType.VarChar,
    max_length: length,
  });
  return {
    collection_name: name,
    description: `knowbase-${kind}-v1:${dimensions}:${spaceId}`,
    enable_dynamic_field: false,
    consistency_level: 'Strong',
    fields: [
      { ...varchar('id', 64), is_primary_key: true, autoID: false },
      ...['document_id', 'content_id', 'generation'].map((field) =>
        varchar(field, 36),
      ),
      { name: 'version', data_type: DataType.Int32 },
      varchar('physical_id', 512),
      varchar('logical_id', 256),
      { name: 'chunk_index', data_type: DataType.Int32 },
      varchar('content', 60000),
      varchar('content_hash', 64),
      varchar('space_id', 64),
      { name: 'embedding', data_type: DataType.FloatVector, dim: dimensions },
    ],
  };
}
export function milvusSuccess(result: {
  status?: { error_code?: string | number; code?: number };
  error_code?: string | number;
  code?: number;
}): void {
  const status = result.status ?? result;
  if (status.error_code !== 'Success' && status.error_code !== 0)
    throw new Error('Milvus shadow operation failed');
  if (status.code !== undefined && status.code !== 0)
    throw new Error('Milvus shadow status failed');
}

export function validateShadowSchema(
  actual: any,
  expected: ReturnType<typeof shadowSchema>,
): void {
  if (
    actual.description !== expected.description ||
    actual.enable_dynamic_field ||
    actual.fields.length !== expected.fields.length
  )
    throw new Error('Shadow collection schema mismatch');
  for (const field of expected.fields) {
    const found = actual.fields.find((value: any) => value.name === field.name);
    const type =
      typeof found?.data_type === 'string'
        ? DataType[found.data_type as keyof typeof DataType]
        : found?.data_type;
    const params = Object.fromEntries(
      (found?.type_params ?? []).map((p: any) => [p.key, String(p.value)]),
    );
    if (
      !found ||
      type !== field.data_type ||
      Boolean(found.is_primary_key) !==
        Object.hasOwn(field, 'is_primary_key') ||
      found.autoID ||
      found.nullable ||
      ('dim' in field && params.dim !== String(field.dim)) ||
      ('max_length' in field && params.max_length !== String(field.max_length))
    )
      throw new Error(`Shadow field mismatch: ${field.name}`);
  }
}
