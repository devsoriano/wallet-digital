import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class RefreshDto {
  @ApiProperty({ description: 'El refresh token entregado en el login' })
  @IsString()
  @MinLength(10)
  refreshToken: string;
}
