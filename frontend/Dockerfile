FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .

# NEXT_PUBLIC_ vars must be present at build time for Next.js to inline them
ENV NEXT_PUBLIC_API_URL=https://animamentor-backend-236270039902.asia-south1.run.app
ENV NEXT_PUBLIC_FIREBASE_API_KEY=AIzaSyB9YPf0qMy0pHYdrq7j6m30jNVcQkGbK1I
ENV NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=animamentor-222c5.firebaseapp.com
ENV NEXT_PUBLIC_FIREBASE_PROJECT_ID=animamentor-222c5
ENV NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=animamentor-222c5.firebasestorage.app
ENV NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=676102055701
ENV NEXT_PUBLIC_FIREBASE_APP_ID=1:676102055701:web:5c701a20a365e8a4e5ab1c
ENV NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID=G-K3JH4RRCFQ

RUN npm run build

# --- Production stage ---
FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

EXPOSE 3000

CMD ["node", "server.js"]
