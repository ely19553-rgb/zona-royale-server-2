'use strict';

const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');

function createAdminApi({ app, io, rooms, waiting, playerRoom, playerState }) {
  const router = express.Router();
  const pool = process.env.DATABASE_URL
    ? new Pool({ connectionString: process.env.DATABASE_URL,
        ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
        max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 })
    : null;
  const JWT_SECRET = process.env.ADMIN_JWT_SECRET;
  const COOKIE = 'zr_admin_session';
  let ready = false;

  app.use(cookieParser());
  app.use('/api/admin', router);

  const dbRequired = (_req, res, next) => {
    if (!pool || !JWT_SECRET || JWT_SECRET.length < 32) {
      return res.status(503).json({ error: 'Painel administrativo ainda não configurado. Configure DATABASE_URL e ADMIN_JWT_SECRET.' });
    }
    if (!ready) return res.status(503).json({ error: 'Banco administrativo inicializando. Tente novamente em instantes.' });
    next();
  };
  const sameOrigin = (req, res, next) => {
    const origin = req.get('origin');
    if (origin) {
      try {
        const u = new URL(origin);
        const host = req.get('x-forwarded-host') || req.get('host');
        const proto = req.get('x-forwarded-proto') || req.protocol;
        if (u.host !== host || u.protocol !== `${proto}:`) return res.status(403).json({ error: 'Origem não autorizada.' });
      } catch { return res.status(403).json({ error: 'Origem inválida.' }); }
    }
    next();
  };
  const auth = async (req, res, next) => {
    try {
      const token = req.cookies && req.cookies[COOKIE];
      if (!token) return res.status(401).json({ error: 'Faça login para continuar.' });
      const payload = jwt.verify(token, JWT_SECRET, { issuer: 'zona-royale-admin' });
      const result = await pool.query('SELECT id,email,display_name,role,active FROM admin_users WHERE id=$1', [payload.sub]);
      const user = result.rows[0];
      if (!user || !user.active) return res.status(401).json({ error: 'Sessão inválida.' });
      req.admin = user;
      next();
    } catch { res.status(401).json({ error: 'Sessão expirada ou inválida.' }); }
  };
  const roles = (...allowed) => (req, res, next) => {
    if (!req.admin || !allowed.includes(req.admin.role)) return res.status(403).json({ error: 'Você não tem permissão para esta ação.' });
    next();
  };
  async function audit(adminId, action, targetType, targetId, details = {}) {
    await pool.query('INSERT INTO admin_audit_log(admin_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5)',
      [adminId, action, targetType, targetId ? String(targetId).slice(0,120) : null, JSON.stringify(details)]);
  }

  router.use(dbRequired);
  router.post('/login', sameOrigin, async (req, res) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 254);
      const password = String(req.body?.password || '');
      const result = await pool.query('SELECT id,email,display_name,role,password_hash,active FROM admin_users WHERE email=$1', [email]);
      const user = result.rows[0];
      const valid = user && user.active && await bcrypt.compare(password, user.password_hash);
      if (!valid) return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
      await pool.query('UPDATE admin_users SET last_login_at=NOW() WHERE id=$1', [user.id]);
      const token = jwt.sign({}, JWT_SECRET, { subject: user.id, issuer: 'zona-royale-admin', expiresIn: '8h' });
      res.cookie(COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: 8*60*60*1000 });
      await audit(user.id, 'LOGIN', 'admin', user.id);
      res.json({ user: { id:user.id, email:user.email, name:user.display_name, role:user.role } });
    } catch (e) { console.error('Admin login:', e.message); res.status(500).json({ error: 'Não foi possível realizar o login.' }); }
  });
  router.post('/logout', sameOrigin, auth, async (req,res) => {
    await audit(req.admin.id, 'LOGOUT', 'admin', req.admin.id);
    res.clearCookie(COOKIE, { httpOnly:true, secure:process.env.NODE_ENV==='production', sameSite:'strict', path:'/' });
    res.json({ ok:true });
  });
  router.get('/me', auth, (req,res) => res.json({ user: { id:req.admin.id,email:req.admin.email,name:req.admin.display_name,role:req.admin.role } }));
  router.get('/dashboard', auth, async (req,res) => {
    const [staff, reports, bans, auditCount] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS total FROM admin_users WHERE active=true'),
      pool.query("SELECT COUNT(*)::int AS total FROM player_reports WHERE status='open'"),
      pool.query("SELECT COUNT(*)::int AS total FROM player_bans WHERE active=true AND (expires_at IS NULL OR expires_at>NOW())"),
      pool.query('SELECT COUNT(*)::int AS total FROM admin_audit_log WHERE created_at>NOW()-INTERVAL \'24 hours\'')
    ]);
    res.json({ onlinePlayers:io.engine.clientsCount, activeRooms:rooms.size, waitingPlayers:waiting.size,
      staff:staff.rows[0].total, openReports:reports.rows[0].total, activeBans:bans.rows[0].total, actions24h:auditCount.rows[0].total });
  });
  router.get('/players', auth, (req,res) => {
    const players = [...io.sockets.sockets.values()].map(s => {
      const state = playerState.get(s.id) || {};
      const roomId = playerRoom.get(s.id) || null;
      return { id:s.id, name:String(state.nm || 'Jogador').slice(0,20), roomId, connectedAt:s.handshake?.time || null,
        skin:state.skin || '', weaponSkin:state.weaponSkin || '' };
    });
    res.json({ players });
  });
  router.get('/rooms', auth, (_req,res) => res.json({ rooms:[...rooms.values()].map(r => ({ id:r.id,name:r.name,mode:r.mode,private:!!r.private,started:!!r.started,players:r.members.length,capacity:r.capacity })) }));
  router.get('/staff', auth, roles('owner','admin'), async (_req,res) => {
    const q = await pool.query('SELECT id,email,display_name,role,active,created_at,last_login_at FROM admin_users ORDER BY created_at DESC');
    res.json({ staff:q.rows });
  });
  router.post('/staff', sameOrigin, auth, roles('owner'), async (req,res) => {
    const email=String(req.body?.email||'').trim().toLowerCase();
    const name=String(req.body?.name||'').trim().slice(0,80);
    const password=String(req.body?.password||'');
    const role=String(req.body?.role||'');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name || password.length<12 || !['admin','moderator'].includes(role))
      return res.status(400).json({ error:'Informe nome, e-mail válido, senha com pelo menos 12 caracteres e perfil administrador ou moderador.' });
    try {
      const hash=await bcrypt.hash(password,12);
      const q=await pool.query('INSERT INTO admin_users(email,display_name,password_hash,role,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,email,display_name,role,active,created_at', [email,name,hash,role,req.admin.id]);
      await audit(req.admin.id,'STAFF_CREATED','admin',q.rows[0].id,{role,email});
      res.status(201).json({ staff:q.rows[0] });
    } catch(e) { if(e.code==='23505') return res.status(409).json({error:'Este e-mail já possui acesso.'}); console.error(e); res.status(500).json({error:'Não foi possível criar o acesso.'}); }
  });
  router.patch('/staff/:id/active', sameOrigin, auth, roles('owner'), async (req,res) => {
    if(req.params.id===req.admin.id) return res.status(400).json({error:'Você não pode desativar seu próprio acesso.'});
    const active=req.body?.active===true;
    const q=await pool.query("UPDATE admin_users SET active=$1,updated_at=NOW() WHERE id=$2 AND role<>'owner' RETURNING id,email,display_name,role,active",[active,req.params.id]);
    if(!q.rowCount) return res.status(404).json({error:'Acesso não encontrado.'});
    await audit(req.admin.id,active?'STAFF_ACTIVATED':'STAFF_DISABLED','admin',req.params.id);
    res.json({staff:q.rows[0]});
  });
  router.get('/reports', auth, async (req,res) => {
    const q=await pool.query('SELECT id,reporter_name,reported_player,reason,description,status,created_at,resolved_at FROM player_reports ORDER BY created_at DESC LIMIT 200');
    res.json({reports:q.rows});
  });
  router.patch('/reports/:id', sameOrigin, auth, roles('owner','admin','moderator'), async (req,res) => {
    const status=['open','reviewing','resolved','rejected'].includes(req.body?.status)?req.body.status:null;
    if(!status) return res.status(400).json({error:'Status inválido.'});
    const q=await pool.query('UPDATE player_reports SET status=$1,resolved_at=CASE WHEN $1 IN (\'resolved\',\'rejected\') THEN NOW() ELSE NULL END,updated_at=NOW() WHERE id=$2 RETURNING id,status',[status,req.params.id]);
    if(!q.rowCount) return res.status(404).json({error:'Denúncia não encontrada.'});
    await audit(req.admin.id,'REPORT_STATUS_CHANGED','report',req.params.id,{status});
    res.json({report:q.rows[0]});
  });
  router.post('/reports', sameOrigin, async (req,res) => {
    const reporter=String(req.body?.reporterName||'Jogador').trim().slice(0,40);
    const reported=String(req.body?.reportedPlayer||'').trim().slice(0,80);
    const reason=String(req.body?.reason||'').trim().slice(0,60);
    const description=String(req.body?.description||'').trim().slice(0,1000);
    if(!reported||!reason) return res.status(400).json({error:'Informe o jogador denunciado e o motivo.'});
    const q=await pool.query('INSERT INTO player_reports(reporter_name,reported_player,reason,description) VALUES($1,$2,$3,$4) RETURNING id,status,created_at',[reporter,reported,reason,description]);
    res.status(201).json({report:q.rows[0]});
  });
  router.get('/bans', auth, roles('owner','admin'), async (_req,res) => {
    const q=await pool.query('SELECT id,player_identifier,player_name,reason,created_by,active,expires_at,created_at FROM player_bans ORDER BY created_at DESC LIMIT 200');
    res.json({bans:q.rows});
  });
  router.post('/bans', sameOrigin, auth, roles('owner','admin'), async (req,res) => {
    const identifier=String(req.body?.playerIdentifier||'').trim().slice(0,120);
    const playerName=String(req.body?.playerName||'').trim().slice(0,80);
    const reason=String(req.body?.reason||'').trim().slice(0,500);
    const hours=req.body?.hours===null||req.body?.hours===undefined?null:Number(req.body.hours);
    if(!identifier||!reason|| (hours!==null&&(!Number.isFinite(hours)||hours<1||hours>8760))) return res.status(400).json({error:'Identificador, motivo e duração válida são obrigatórios.'});
    const expires=hours===null?null:new Date(Date.now()+hours*3600000);
    const q=await pool.query('INSERT INTO player_bans(player_identifier,player_name,reason,created_by,expires_at) VALUES($1,$2,$3,$4,$5) RETURNING id,player_identifier,player_name,reason,active,expires_at,created_at',[identifier,playerName,reason,req.admin.id,expires]);
    await audit(req.admin.id,'BAN_RECORDED','player',identifier,{reason,hours});
    res.status(201).json({ban:q.rows[0],note:'Punição registrada. A aplicação automática no jogo depende da integração de identificadores permanentes de conta.'});
  });
  router.get('/audit', auth, roles('owner','admin'), async (_req,res) => {
    const q=await pool.query('SELECT l.id,l.action,l.target_type,l.target_id,l.details,l.created_at,u.email AS admin_email,u.display_name AS admin_name FROM admin_audit_log l LEFT JOIN admin_users u ON u.id=l.admin_id ORDER BY l.created_at DESC LIMIT 250');
    res.json({events:q.rows});
  });

  async function initialize() {
    if(!pool || !JWT_SECRET || JWT_SECRET.length<32) {
      console.warn('[ADMIN] Painel desativado: configure DATABASE_URL e ADMIN_JWT_SECRET (mínimo 32 caracteres).');
      return;
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS admin_users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email VARCHAR(254) UNIQUE NOT NULL,
        display_name VARCHAR(80) NOT NULL, password_hash TEXT NOT NULL,
        role VARCHAR(16) NOT NULL CHECK(role IN ('owner','admin','moderator')),
        active BOOLEAN NOT NULL DEFAULT TRUE, created_by UUID REFERENCES admin_users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_login_at TIMESTAMPTZ
      );
      CREATE TABLE IF NOT EXISTS admin_audit_log (
        id BIGSERIAL PRIMARY KEY, admin_id UUID REFERENCES admin_users(id) ON DELETE SET NULL,
        action VARCHAR(80) NOT NULL, target_type VARCHAR(40), target_id VARCHAR(120), details JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS player_reports (
        id BIGSERIAL PRIMARY KEY, reporter_name VARCHAR(40) NOT NULL, reported_player VARCHAR(80) NOT NULL,
        reason VARCHAR(60) NOT NULL, description VARCHAR(1000) NOT NULL DEFAULT '', status VARCHAR(16) NOT NULL DEFAULT 'open'
          CHECK(status IN ('open','reviewing','resolved','rejected')), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), resolved_at TIMESTAMPTZ
      );
      CREATE TABLE IF NOT EXISTS player_bans (
        id BIGSERIAL PRIMARY KEY, player_identifier VARCHAR(120) NOT NULL, player_name VARCHAR(80) NOT NULL DEFAULT '',
        reason VARCHAR(500) NOT NULL, created_by UUID REFERENCES admin_users(id), active BOOLEAN NOT NULL DEFAULT TRUE,
        expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    const email=String(process.env.OWNER_EMAIL||'').trim().toLowerCase();
    const password=String(process.env.OWNER_PASSWORD||'');
    if(email && password.length>=12) {
      const exists=await pool.query("SELECT id FROM admin_users WHERE role='owner' LIMIT 1");
      if(!exists.rowCount) {
        const hash=await bcrypt.hash(password,12);
        await pool.query("INSERT INTO admin_users(email,display_name,password_hash,role) VALUES($1,$2,$3,'owner') ON CONFLICT(email) DO NOTHING",[email,String(process.env.OWNER_NAME||'Proprietário').slice(0,80),hash]);
        console.log('[ADMIN] Conta inicial do proprietário criada.');
      }
    } else {
      console.warn('[ADMIN] Defina OWNER_EMAIL e OWNER_PASSWORD (mínimo 12 caracteres) para criar o proprietário inicial.');
    }
    ready=true;
    console.log('[ADMIN] Banco administrativo pronto.');
  }
  initialize().catch(err=>{ console.error('[ADMIN] Falha ao inicializar banco:',err.message); });
  return { pool };
}

module.exports = createAdminApi;
