import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { REJECTION_REASONS } from '../application/review.service';
import type { RejectionReason } from '../application/review.service';

export class ApproveProposalDto {
  @ApiProperty({ example: 'ana.auditora' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  reviewer!: string;

  @ApiPropertyOptional({ example: { data_fim: '2024-04-20' }, description: 'Correções de campos (o tipo não pode mudar)' })
  @IsOptional()
  @IsObject()
  corrections?: Record<string, unknown>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}

export class RejectProposalDto {
  @ApiProperty({ example: 'ana.auditora' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  reviewer!: string;

  @ApiProperty({ enum: REJECTION_REASONS })
  @IsIn(REJECTION_REASONS as unknown as string[])
  reasonCode!: RejectionReason;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}
