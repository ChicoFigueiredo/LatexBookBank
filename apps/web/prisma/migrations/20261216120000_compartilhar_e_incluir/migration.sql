-- CreateTable
CREATE TABLE "publication_shares" (
    "publicationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("publicationId", "workspaceId"),
    CONSTRAINT "publication_shares_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "publications" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "publication_shares_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "workspace_inclusions" (
    "parentId" TEXT NOT NULL,
    "childId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("parentId", "childId"),
    CONSTRAINT "workspace_inclusions_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "workspaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "workspace_inclusions_childId_fkey" FOREIGN KEY ("childId") REFERENCES "workspaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "publication_shares_workspaceId_idx" ON "publication_shares"("workspaceId");

-- CreateIndex
CREATE INDEX "workspace_inclusions_childId_idx" ON "workspace_inclusions"("childId");
