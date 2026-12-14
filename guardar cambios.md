# GUARDAR CAMBIOS – PEDIDOS 360

Guía oficial para guardar modificaciones y publicarlas en producción.

## 1. Infraestructura

- Proyecto local: ~/proyectos/pedidos360
- Rama principal: main
- GitHub: pedido360/demo
- Hosting: Vercel
- Proyecto Vercel: demo
- Dominio: https://pedidos360.shop
- Rama de producción: main
- Supabase producción: mpoxputbknmslvgpqult
- Supabase pruebas: pedidos360-test

Vercel despliega automáticamente cuando se publica en main.

## 2. Reglas de seguridad

1. Trabajar y probar primero en local.
2. No modificar archivos .env.
3. No usar git add . ni git add -A.
4. Agregar únicamente los archivos de la mejora.
5. No incluir copias de seguridad, instaladores ni temporales.
6. No modificar agentes de impresión si la mejora no lo requiere.
7. No alterar WhatsApp ni sus colas por cambios del módulo de meseros.
8. No ejecutar migraciones ajenas a la mejora.
9. No usar git reset --hard ni git clean.
10. No publicar sin autorización explícita.

## 3. Validar cambios

Ejecutar segun corresponda:

    npx tsc --noEmit
    git diff --check
    git diff --cached --check

Revisar archivos y rama:

    git status -sb
    git diff
    git diff --cached

## 4. Guardar cambios en Git

Agregar solo archivos de la mejora:

    git add -- ruta/archivo1 ruta/archivo2

Revisar lo preparado:

    git diff --cached --stat
    git diff --cached --check

Crear el commit:

    git commit -m "feat: descripcion de la mejora"

Nunca usar git add . ni git add -A.

## 5. Supabase: migraciones

Proyecto de produccion: mpoxputbknmslvgpqult.

Usar CLI temporal:

    npx --yes supabase@latest login
    npx --yes supabase@latest projects list
    npx --yes supabase@latest link --project-ref mpoxputbknmslvgpqult

Consultar historial:

    npx --yes supabase@latest migration list --remote

IMPORTANTE:
- No ejecutar db push a ciegas: puede aplicar otras migraciones pendientes.
- Revisar el SQL completo antes de ejecutarlo.
- Aplicar unicamente la migracion autorizada.
- No tocar las demas migraciones pendientes.

Ejecutar exclusivamente el archivo autorizado:

    npx --yes supabase@latest db query --remote --file supabase/migrations/NOMBRE.sql --yes

Verificar el resultado con una consulta de solo lectura:

    npx --yes supabase@latest db query --remote --read-only "CONSULTA SQL DE VERIFICACION"

db query --file ejecuta el SQL, pero no debe asumirse que registra automaticamente la migracion en el historial.

## 6. Publicar en GitHub

Antes del push:

    git status -sb
    git log --oneline origin/main..main

Confirmar que los commits contienen solo la mejora autorizada.

Publicar:

    git push origin main

Repositorio: pedido360/demo.
Rama de produccion: main.

## 7. Verificar Vercel

Vercel despliega automaticamente al recibir cambios en main.

1. Revisar el despliegue del commit publicado.
2. Esperar estado Ready.
3. Abrir https://pedidos360.shop.
4. Comprobar inicio y funciones modificadas.
5. Revisar errores si aparecen.

El push no significa que el despliegue haya terminado.

## 8. Reglas finales

- No modificar agentes Windows si no es necesario.
- No mezclar cambios de WhatsApp con el modulo de meseros.
- No modificar variables de entorno, RLS ni cierres de cuenta sin autorizacion.
- No borrar archivos ajenos ni limpiar el repositorio.
- No provocar errores artificiales en produccion.
- Registrar las pruebas pendientes, especialmente las fisicas.

## 9. Como recuperar esta guia

En una proxima sesion decir:

Socio, vamos a guardar cambios en Pedidos 360. Consulta el archivo guardar cambios.md y sigamos el procedimiento.

Este documento es la referencia para futuros despliegues. Actualizarlo si cambia la infraestructura.
