import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { RagController } from './rag.controller';
import { IndexingModule } from '../indexing/indexing.module';
import { SourceController } from './source.controller';
import { SourceQueryService } from './source-query.service';
import { RagQueryService } from './rag-query.service';

@Module({
  imports: [DocumentsModule, PipelineModule, IndexingModule],
  controllers: [RagController, SourceController],
  providers: [RagQueryService, SourceQueryService],
  exports: [RagQueryService],
})
export class RagModule {}
