import { Injectable, Optional } from '@nestjs/common';
import {
  DocumentSearchResult,
  VectorIndexService,
} from '../pipeline/vector-index/vector-index.service';
import { SearchDocumentsDto } from './dto/search-documents.dto';
import { AuthUser } from '../auth/auth.types';
import { DocumentQueryService } from '../documents/document-query.service';

@Injectable()
export class SearchQueryService {
  constructor(
    private readonly vectorIndex: VectorIndexService,
    @Optional() private readonly documentQuery?: DocumentQueryService,
  ) {}

  async searchDocuments(
    query: SearchDocumentsDto,
    user?: AuthUser,
  ): Promise<DocumentSearchResult> {
    const allowedDocumentScope = user
      ? ((await this.documentQuery?.findVisiblePublishedScope(user)) ?? [])
      : undefined;
    const allowedDocumentIds = allowedDocumentScope?.map(
      (item) => item.documentId,
    );
    return this.vectorIndex.searchDocuments({
      keyword: this.clean(query.keyword),
      category: this.clean(query.category),
      team: this.clean(query.team),
      tag: this.clean(query.tag),
      page: query.page,
      pageSize: query.pageSize,
      allowedDocumentIds,
      ...(allowedDocumentScope ? { allowedDocumentScope } : {}),
    });
  }

  private clean(value?: string): string | undefined {
    const normalized = value?.trim();
    return normalized || undefined;
  }
}
