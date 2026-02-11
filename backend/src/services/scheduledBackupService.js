const cron = require('node-cron');
const { ScheduledBackup } = require('../models');
const { spawn } = require('child_process');
const fs = require('fs').promises;
const path = require('path');

// Répertoires de sauvegarde
const BACKUP_DIR = path.join(__dirname, '../../backups');

// Utilitaires
const formatDate = () => {
  const now = new Date();
  return now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
};

const getDatabaseConfig = () => {
  const config = require('../config/database');
  const env = process.env.NODE_ENV || 'development';
  return config[env];
};

// PostgreSQL - no external tool path needed

const getFileSize = async (filePath) => {
  try {
    const stats = await fs.stat(filePath);
    return stats.size;
  } catch (error) {
    return 0;
  }
};

const cleanupOldBackups = async (retentionCount = 3) => {
  try {
    const files = await fs.readdir(BACKUP_DIR);
    const sqlFiles = files.filter(file => file.endsWith('.sql'));
    
    if (sqlFiles.length <= retentionCount) {
      console.log(`📁 ${sqlFiles.length} sauvegardes trouvées (limite: ${retentionCount}). Aucun nettoyage nécessaire.`);
      return { deleted: 0, kept: sqlFiles.length };
    }
    
    const backupsWithStats = await Promise.all(
      sqlFiles.map(async (filename) => {
        const filePath = path.join(BACKUP_DIR, filename);
        const stats = await fs.stat(filePath);
        return {
          filename,
          filePath,
          created_at: stats.mtime
        };
      })
    );
    
    backupsWithStats.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    
    const toKeep = backupsWithStats.slice(0, retentionCount);
    const toDelete = backupsWithStats.slice(retentionCount);
    
    console.log(`🗑️ Nettoyage auto: Garder ${toKeep.length} sauvegardes, supprimer ${toDelete.length}`);
    
    for (const backup of toDelete) {
      await fs.unlink(backup.filePath);
      console.log(`  ❌ Supprimé: ${backup.filename}`);
    }
    
    return { deleted: toDelete.length, kept: toKeep.length };
  } catch (error) {
    console.error('❌ Erreur nettoyage auto sauvegardes:', error);
    throw error;
  }
};

const executeScheduledBackup = async () => {
  try {
    console.log('🔍 Vérification des sauvegardes planifiées...');
    
    const config = await ScheduledBackup.findOne({
      where: { enabled: true },
      order: [['createdAt', 'DESC']]
    });
    
    if (!config) {
      console.log('ℹ️ Aucune sauvegarde planifiée active');
      return;
    }
    
    const now = new Date();
    
    // Vérifier si c'est le moment d'exécuter
    if (config.nextRunAt && now < new Date(config.nextRunAt)) {
      console.log(`⏰ Prochaine sauvegarde prévue à: ${config.nextRunAt}`);
      return;
    }
    
    console.log('🚀 Démarrage de la sauvegarde planifiée automatique...');
    
    const dbConfig = getDatabaseConfig();
    const timestamp = formatDate();
    const filename = `backup_${dbConfig.database}_${timestamp}_${config.backupType}_auto.sql`;
    const filePath = path.join(BACKUP_DIR, filename);
    
    // Créer le répertoire si nécessaire
    await fs.mkdir(BACKUP_DIR, { recursive: true });
    
    // PostgreSQL backup via Sequelize
    const { sequelize } = require('../models');
    let sqlContent = `-- PostgreSQL Auto Backup: ${dbConfig.database}\n-- Date: ${new Date().toISOString()}\n-- Type: ${config.backupType}\n\n`;

    const [tables] = await sequelize.query(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' ORDER BY table_name
    `);

    for (const table of tables) {
      const tableName = table.table_name;
      sqlContent += `-- Table: ${tableName}\n`;

      if (config.backupType === 'full') {
        const [rows] = await sequelize.query(`SELECT * FROM "${tableName}"`);
        for (const row of rows) {
          const cols = Object.keys(row).map(c => `"${c}"`).join(', ');
          const vals = Object.values(row).map(v =>
            v === null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`
          ).join(', ');
          sqlContent += `INSERT INTO "${tableName}" (${cols}) VALUES (${vals});\n`;
        }
      }
      sqlContent += '\n';
    }

    await fs.writeFile(filePath, sqlContent, 'utf8');
    
    const fileSize = await getFileSize(filePath);
    
    if (fileSize === 0) {
      throw new Error('Fichier de sauvegarde vide');
    }
    
    console.log(`✅ Sauvegarde créée: ${filename} (${fileSize} octets)`);
    
    // Nettoyer les anciennes sauvegardes
    const cleanupResult = await cleanupOldBackups(config.retentionCount);
    console.log(`🗑️ Nettoyage: ${cleanupResult.deleted} supprimées, ${cleanupResult.kept} conservées`);
    
    // Mettre à jour la configuration
    const nextRun = new Date(now.getTime() + config.intervalDays * 24 * 60 * 60 * 1000);
    
    await config.update({
      lastRunAt: now,
      nextRunAt: nextRun
    });
    
    console.log(`📅 Prochaine sauvegarde: ${nextRun.toISOString()}`);
    
  } catch (error) {
    console.error('❌ Erreur lors de la sauvegarde planifiée automatique:', error);
  }
};

// Fonction d'initialisation du service de sauvegarde planifiée
const initScheduledBackupService = () => {
  console.log('🔧 Initialisation du service de sauvegarde planifiée...');
  
  // Vérifier toutes les heures
  // Format cron: minute heure jour mois jour_semaine
  // '0 * * * *' = toutes les heures à la minute 0
  cron.schedule('0 * * * *', async () => {
    console.log('⏰ Vérification planifiée des sauvegardes (toutes les heures)');
    await executeScheduledBackup();
  });
  
  // Exécuter aussi au démarrage après 30 secondes
  setTimeout(async () => {
    console.log('🚀 Vérification initiale des sauvegardes au démarrage');
    await executeScheduledBackup();
  }, 30000);
  
  console.log('✅ Service de sauvegarde planifiée initialisé');
  console.log('   - Vérification: toutes les heures');
  console.log('   - Vérification initiale: dans 30 secondes');
};

module.exports = {
  initScheduledBackupService,
  executeScheduledBackup
};
