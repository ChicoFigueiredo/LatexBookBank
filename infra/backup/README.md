# Backup do LatexBookBank na nuvem

Padrão do Backup da VPS (ADR 0027): `restic` cifrado e com deduplicação num repositório local
(`/mnt/bak/LatexBookBank/restic`), copiado para cada Destino em nuvem do rclone
(`GoogleDrive:LatexBookBank/restic` e `DriveSpeakMaxx:LatexBookBank/restic`). Retenção 7 diários,
4 semanais e 12 mensais; prune aos domingos.

Entra no backup: o retrato do banco (API de backup do SQLite, com o app no ar), `data/storage` e os
caches `data/*.json`. Não entram `.env*` nem chaves.

- Instalar o timer (04:30 todo dia):
  `cp infra/backup/systemd/lbb-backup-nuvem.* ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now lbb-backup-nuvem.timer`
- Antes de gravar no banco real: `infra/backup/backup-nuvem.sh antes-<livro>`
- Logs: `~/lbb-ensaios/backups/nuvem-log/` e `<Destino>:LatexBookBank/log/`.
- Senha: `~/.config/restic/lbb-senha`. **Sem ela o backup não abre**: guarde uma cópia fora desta máquina.

## Restaurar

```sh
export RESTIC_PASSWORD_FILE=~/.config/restic/lbb-senha
restic -r rclone:GoogleDrive:LatexBookBank/restic snapshots --host lbb
restic -r rclone:GoogleDrive:LatexBookBank/restic restore latest --host lbb --target /caminho/restauro
```

O banco volta como `…/nuvem-staging/latexbookbank.db`; pare o `lbr-app`, troque o arquivo (sem
`-wal`/`-shm` antigos) e suba de novo.
