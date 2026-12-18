import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { loadConfig, loadDotEnv } from './config/app-config';
import { DomainExceptionFilter } from './shared/http/domain-exception.filter';

async function bootstrap() {
  loadDotEnv();
  const config = loadConfig(); // falha rápido com mensagem clara se o .env estiver inválido
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new DomainExceptionFilter());
  app.enableShutdownHooks();

  const doc = new DocumentBuilder()
    .setTitle('Auditoria Contratual — Núcleo')
    .setDescription(
      'Consolidação temporal, controle de saldo, motor de regras por categoria e pipeline de IA com aprovação humana.',
    )
    .setVersion('1.0.0')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc));

  await app.listen(config.PORT);
  new Logger('Bootstrap').log(`API em http://localhost:${config.PORT} — Swagger em /docs`);
}

void bootstrap();
