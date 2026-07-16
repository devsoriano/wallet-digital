import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { RpcToHttpFilter, validarEntorno } from '@app/common';
import { AppModule } from './app.module';

async function bootstrap() {
  validarEntorno();

  const app = await NestFactory.create(AppModule);

  app.use(helmet());
  app.enableCors({ origin: process.env.CORS_ORIGIN ?? false, credentials: true });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      // Un campo de más no se ignora en silencio: se rechaza. Si un cliente
      // manda "role":"admin" en el registro, tiene que enterarse de que no
      // cuela, no creer que funcionó.
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  app.useGlobalFilters(new RpcToHttpFilter());

  const config = new DocumentBuilder()
    .setTitle('Wallet + Crédito API')
    .setDescription(
      'Wallet digital y sistema de crédito. Los endpoints marcados con candado ' +
        'requieren el access token del login en la cabecera Authorization.',
    )
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  Logger.log(`gateway en http://localhost:${port} — swagger en /docs`, 'Bootstrap');
}
bootstrap();
