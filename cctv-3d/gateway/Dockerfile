FROM node:22-alpine
RUN apk add --no-cache iputils
WORKDIR /gw
COPY gateway.mjs .
USER node
CMD ["node", "gateway.mjs"]
