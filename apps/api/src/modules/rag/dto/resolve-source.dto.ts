import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class ResolveSourceDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  version!: number;

  @IsOptional()
  @IsUUID()
  contentId?: string;

  @IsOptional()
  @IsUUID()
  generation?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  chunkIndex?: number;
}
