import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({ example: 'rafael@fintech.test' })
  @IsEmail({}, { message: 'El email no es válido' })
  @MaxLength(255)
  email: string;

  @ApiProperty({ example: 'Password123!' })
  @IsString()
  @MinLength(1, { message: 'La contraseña es obligatoria' })
  @MaxLength(72)
  password: string;
}
