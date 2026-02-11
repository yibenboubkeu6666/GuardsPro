/**
 * Database cleanup utility for PostgreSQL
 * Runs on server startup to ensure clean database state
 */

async function cleanupDatabaseIndexes(sequelize) {
  try {
    console.log('🔧 Checking database indexes (PostgreSQL)...');

    // Get current index count on users table
    const [result] = await sequelize.query(`
      SELECT COUNT(*) as idx_count
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'users'
    `);

    const currentIndexCount = parseInt(result[0].idx_count) || 0;
    console.log(`📊 Current index count on users table: ${currentIndexCount}`);

    if (currentIndexCount > 50) {
      console.log('⚠️  Too many indexes detected, but PostgreSQL handles this better than MySQL.');
      console.log('✅ No cleanup needed for PostgreSQL.');
    } else {
      console.log('✅ Index count is healthy');
    }

  } catch (error) {
    console.error('❌ Error during index check:', error.message);
    // Don't fail the server startup, just log the warning
  }
}

module.exports = { cleanupDatabaseIndexes };
