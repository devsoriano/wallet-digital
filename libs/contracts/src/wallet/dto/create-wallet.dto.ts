import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

export class CreateWalletDto {
  @ApiProperty({ example: 'USD', enum: ['USD', 'EUR', 'COP'], required: false, default: 'USD' })
  @IsOptional()
  @IsIn(['USD', 'EUR', 'COP'], { message: 'La moneda debe ser USD, EUR o COP' })
  currency?: string;
}
