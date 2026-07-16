import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

/**
 * El monto viaja como string, no como number.
 *
 * JSON.parse convierte los números a double, y un double no representa 0.1
 * exactamente. Aceptar `number` aquí significaría que el importe ya llega
 * corrompido antes de tocar el NUMERIC(19,4) de postgres. El string cruza la
 * frontera intacto y postgres lo parsea con precisión decimal.
 */
const MONTO = {
  message: 'El monto debe ser un decimal positivo con hasta 4 decimales, p.ej. "150.50"',
};

export class DepositDto {
  @ApiProperty({ example: '150.50', description: 'Decimal como string, para no perder precisión' })
  @Matches(/^\d{1,15}(\.\d{1,4})?$/, MONTO)
  amount: string;

  @ApiProperty({ description: 'public_id de la wallet destino', format: 'uuid' })
  @IsUUID('4', { message: 'walletId debe ser un UUID' })
  walletId: string;

  @ApiProperty({ required: false, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}

export class WithdrawDto {
  @ApiProperty({ example: '50.00' })
  @Matches(/^\d{1,15}(\.\d{1,4})?$/, MONTO)
  amount: string;

  @ApiProperty({ description: 'public_id de la wallet origen', format: 'uuid' })
  @IsUUID('4', { message: 'walletId debe ser un UUID' })
  walletId: string;

  @ApiProperty({ required: false, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}

export class TransferDto {
  @ApiProperty({ example: '75.25' })
  @Matches(/^\d{1,15}(\.\d{1,4})?$/, MONTO)
  amount: string;

  @ApiProperty({ description: 'public_id de la wallet origen', format: 'uuid' })
  @IsUUID('4', { message: 'fromWalletId debe ser un UUID' })
  fromWalletId: string;

  @ApiProperty({ description: 'public_id de la wallet destino', format: 'uuid' })
  @IsUUID('4', { message: 'toWalletId debe ser un UUID' })
  toWalletId: string;

  @ApiProperty({ required: false, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}
