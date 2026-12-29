-- Each client's SWARRM record (lib/swarm.ts). Their funnels live in SWARRM.
CREATE TABLE "SwarmAccount" (
    "clientId" TEXT NOT NULL,
    "swarmId" TEXT,
    "problem" TEXT,
    "message" TEXT,
    "triedAt" TIMESTAMP(3),
    "readyAt" TIMESTAMP(3),
    "testedDay" TEXT,
    "broken" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "SwarmAccount_pkey" PRIMARY KEY ("clientId")
);

CREATE UNIQUE INDEX "SwarmAccount_swarmId_key" ON "SwarmAccount"("swarmId");

ALTER TABLE "SwarmAccount" ADD CONSTRAINT "SwarmAccount_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
