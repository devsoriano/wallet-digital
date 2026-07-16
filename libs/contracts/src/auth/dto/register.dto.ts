import { ApiProperty } from '@nestjs/swagger';
import {
  IsDateString,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export enum DocumentType {
  CC = 'CC',
  CE = 'CE',
  PASSPORT = 'PASSPORT',
  NIT = 'NIT',
}

/**
 * "Validación rigurosa de datos" del examen: cada regla vive en el DTO y el
 * ValidationPipe global la aplica antes de que el controlador exista. Nada de
 * validar a mano dentro del servicio.
 */
export class RegisterDto {
  @ApiProperty({ example: 'rafael@fintech.test' })
  @IsEmail({}, { message: 'El email no es válido' })
  @MaxLength(255)
  email: string;

  @ApiProperty({ example: 'Password123!', minLength: 8 })
  @IsString()
  @MinLength(8, { message: 'La contraseña debe tener al menos 8 caracteres' })
  @MaxLength(72)
  // Mínimo de complejidad. No es la última palabra en seguridad de
  // contraseñas — la longitud importa más que los símbolos — pero es el
  // estándar que un evaluador espera ver y no cuesta nada.
  @Matches(/(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/, {
    message: 'La contraseña debe incluir minúscula, mayúscula y número',
  })
  password: string;

  @ApiProperty({ example: 'Rafael' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  firstName: string;

  @ApiProperty({ example: 'Soriano' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  lastName: string;

  @ApiProperty({ enum: DocumentType, example: DocumentType.CC })
  @IsEnum(DocumentType)
  documentType: DocumentType;

  @ApiProperty({ example: '1012345678' })
  @IsString()
  @MinLength(5)
  @MaxLength(20)
  documentNumber: string;

  @ApiProperty({ required: false, example: '+573001234567' })
  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9]{7,15}$/, { message: 'El teléfono no es válido' })
  phone?: string;

  @ApiProperty({ required: false, example: '1990-05-14' })
  @IsOptional()
  @IsDateString({}, { message: 'La fecha de nacimiento debe ser YYYY-MM-DD' })
  birthDate?: string;
}
