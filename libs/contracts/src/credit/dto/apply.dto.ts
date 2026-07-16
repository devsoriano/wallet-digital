import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class ApplyCreditDto {
  @ApiProperty({ example: '5000.00', description: 'Decimal como string, para no perder precisión' })
  @Matches(/^\d{1,15}(\.\d{1,4})?$/, { message: 'El monto debe ser un decimal positivo' })
  amount: string;

  @ApiProperty({ example: 12, minimum: 1, maximum: 120 })
  @IsInt()
  @Min(1, { message: 'El plazo mínimo es 1 mes' })
  @Max(120, { message: 'El plazo máximo es 120 meses' })
  termMonths: number;

  @ApiProperty({ required: false, example: 'libre inversión' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  purpose?: string;
}

export class ApproveCreditDto {
  @ApiProperty({ required: false, example: '4500.00', description: 'Si se omite, se aprueba el monto solicitado' })
  @IsOptional()
  @Matches(/^\d{1,15}(\.\d{1,4})?$/, { message: 'El monto debe ser un decimal positivo' })
  approvedAmount?: string;

  @ApiProperty({ example: '0.0250', description: 'Tasa mensual. 0.025 = 2.5%' })
  @Matches(/^0(\.\d{1,4})?$/, { message: 'La tasa mensual debe estar entre 0 y 1, p.ej. "0.025"' })
  interestRate: string;
}

export class RejectCreditDto {
  @ApiProperty({ example: 'Score crediticio insuficiente' })
  @IsString()
  @MaxLength(500)
  reason: string;
}

export class PayInstallmentDto {
  @ApiProperty({ description: 'public_id de la wallet desde la que se paga', format: 'uuid' })
  @IsString()
  walletId: string;

  @ApiProperty({ required: false, description: 'Número de cuota. Si se omite, paga la más antigua pendiente' })
  @IsOptional()
  @IsInt()
  @Min(1)
  installmentNumber?: number;
}
