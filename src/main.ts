import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  app.enableCors({
    origin: [
      'http://localhost:5173',
      'http://localhost:3000',
      ...(process.env.FRONTEND_URL
        ? [process.env.FRONTEND_URL.replace(/\/$/, '')]
        : []),
    ],
  });

  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const port = Number(process.env.PORT ?? 5000);

  if (process.env.NODE_ENV === 'test') {
    await app.listen(port, '127.0.0.1');
  } else {
    await app.listen(port);
  }

  console.log(
    `Smart Travel System NestJS API running at http://localhost:${port}/api`,
  );
}

void bootstrap();
