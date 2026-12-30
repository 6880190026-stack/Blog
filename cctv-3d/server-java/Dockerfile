# SATS เว็บ + API (Java · Spring Boot) — ใช้หน้าเว็บ migrations และฟอนต์ชุดเดียวกับเวอร์ชัน Node
# สร้างจากโฟลเดอร์ cctv-3d:  docker build -f server-java/Dockerfile -t sats-java .
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY server-java/pom.xml ./
RUN mvn -q -B dependency:go-offline
COPY server-java/src ./src
RUN mvn -q -B package -DskipTests

FROM eclipse-temurin:21-jre
# ชื่อไฟล์ภาษาไทยในถังเก็บ (fs) และข้อความใน log ต้องเป็น UTF-8
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8 NODE_ENV=production \
    PUBLIC_DIR=/app/public MIGRATIONS_DIR=/app/migrations FONTS_DIR=/app/fonts
WORKDIR /app
COPY --from=build /src/target/sats-server.jar ./sats-server.jar
COPY server/public ./public
COPY server/src/migrations ./migrations
COPY server/assets/fonts ./fonts
RUN useradd -r -u 10001 sats && chmod -R a+rX /app
USER sats
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD wget -q -O /dev/null http://127.0.0.1:8080/api/health || exit 1
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-jar", "/app/sats-server.jar"]
