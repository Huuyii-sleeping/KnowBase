import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsOptional,
  Matches,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class ReviewParseDto {
  @IsUUID() taskId!: string;
  @IsBoolean() accept!: boolean;
  @IsBoolean() acknowledgeIssues!: boolean;
  @IsString() @MinLength(3) @MaxLength(2000) note!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @Matches(/^(?:merged-title-\d{1,9}|split-row-\d{1,9}-\d{1,9})$/, {
    each: true,
  })
  tableCorrectionIds?: string[];
}
