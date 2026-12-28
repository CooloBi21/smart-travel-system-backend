import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { PoolClient } from 'pg';

interface ApplicationRow {applicant_user_id:number|null;id:number; status:string; email:string; company_name:string; invitation_version:number; review_note:string|null; representative:string;phone:string;description:string|null}
import { DatabaseService } from '../database/database.service';
import { EmailNotificationsService } from '../email-notifications/email-notifications.service';
import { PartnerAccountActivationDto, PartnerActivationDto, PartnerApplicationDto, PartnerContactDto, PartnerDecisionDto } from './partners.dto';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const PUBLIC_FIELDS = 'id,company_name,tax_code,representative,email,phone,address,description,status,reviewed_by,reviewed_at,review_note,company_id,activation_expires_at,created_at,updated_at';
const unique = (error: unknown) => (error as {code?: string})?.code === '23505';

@Injectable()
export class PartnersService {
  constructor(private readonly db: DatabaseService, private readonly email: EmailNotificationsService) {}

  async submit(userId: number, dto: PartnerApplicationDto) {
    if (dto.companyName.trim().length < 2 || dto.representative.trim().length < 2 || dto.address.trim().length < 5)
      throw new BadRequestException('Thông tin doanh nghiệp chưa đầy đủ.');
    try {
      return await this.db.withTransaction(async c => {
        const account = await this.lockCustomer(c,userId);
        const email = account.email.trim().toLowerCase();
        const r = await c.query(`INSERT INTO public.company_applications
          (company_name,tax_code,representative,email,phone,address,description,applicant_user_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,status`,
          [dto.companyName.trim(),dto.taxCode,dto.representative.trim(),email,dto.phone.trim(),dto.address.trim(),dto.description?.trim() || null,userId]);
        await this.audit(c,r.rows[0].id,userId,'SUBMITTED',null);
        return r.rows[0];
      });
    } catch (e) {
      if (unique(e)) throw new ConflictException('Email hoặc mã số doanh nghiệp đã có hồ sơ đang xử lý.');
      throw e;
    }
  }

  async myApplication(userId:number) {
    const result=await this.db.query(`SELECT id,company_name,tax_code,representative,phone,address,description,status,review_note,activation_expires_at,created_at,updated_at
      FROM public.company_applications WHERE applicant_user_id=$1 ORDER BY id DESC LIMIT 1`,[userId]);
    return result.rows[0] ?? null;
  }

  async list(status?: string, before?: number) {
    if (status && !['PENDING','NEED_INFO','REJECTED','APPROVED','ACTIVATED'].includes(status))
      throw new BadRequestException('Trạng thái không hợp lệ.');
    if (before !== undefined && (!Number.isInteger(before) || before < 1)) throw new BadRequestException('Phân trang không hợp lệ.');
    const r = await this.db.query(`SELECT ${PUBLIC_FIELDS} FROM public.company_applications
      WHERE ($1::text IS NULL OR status=$1) AND ($2::int IS NULL OR id<$2)
      ORDER BY id DESC LIMIT 51`,[status || null,before ?? null]);
    return {rows:r.rows.slice(0,50),nextBefore:r.rows.length>50?r.rows[49].id:null};
  }

  async events(id: number) {
    const r=await this.db.query('SELECT id,actor_id,action,note,created_at FROM public.company_application_events WHERE application_id=$1 ORDER BY id',[id]);
    return r.rows;
  }

  async decide(id: number, actor: number, dto: PartnerDecisionDto) {
    const note=dto.note.trim();
    if (dto.status !== 'APPROVED' && !note) throw new BadRequestException('Vui lòng nhập lý do.');
    return this.db.withTransaction(async c => {
      const row = await this.lockApplication(c,id);
      if (row.status !== 'PENDING') throw new ConflictException('Hồ sơ không còn chờ xét duyệt.');
      if (dto.status === 'APPROVED') {
        await this.assertApplicant(c,row);
        await this.issueInvitation(c,row,actor,note,false);
      } else {
        await c.query('UPDATE public.company_applications SET status=$2,reviewed_by=$3,reviewed_at=now(),review_note=$4 WHERE id=$1',[id,dto.status,actor,note]);
        await this.audit(c,id,actor,dto.status,note);
        await this.email.enqueuePartnerMessage(c,{eventKey:`partner:${id}:${dto.status}`,eventType:dto.status==='NEED_INFO'?'PARTNER_NEED_INFO':'PARTNER_REJECTED',
          recipient:row.email,companyName:row.company_name,subject:dto.status==='NEED_INFO'?'Yêu cầu bổ sung hồ sơ đối tác':'Kết quả xét duyệt hồ sơ đối tác',
          message:note+(dto.status==='NEED_INFO'?'\\nVui lòng vào mục Hợp tác với STS để cập nhật và gửi lại hồ sơ.':'')});
      }
      return {id,status:dto.status,emailQueued:true};
    });
  }

  async resend(id:number,actor:number) {
    return this.db.withTransaction(async c=>{
      const row=await this.lockApplication(c,id);
      if(row.status!=='APPROVED') throw new ConflictException('Chỉ hồ sơ đã duyệt và chưa kích hoạt được cấp lại liên kết.');
      await this.assertApplicant(c,row);
      await this.issueInvitation(c,row,actor,row.review_note || '',true);
      return {id,status:'APPROVED',emailQueued:true};
    });
  }

  async activate(dto: PartnerActivationDto) {
    return this.activateApproved(dto.password, { tokenHash: digest(dto.token) });
  }

  async activateMyApplication(userId: number, dto: PartnerAccountActivationDto) {
    return this.activateApproved(dto.password, { userId });
  }

  private async activateApproved(password: string, source: { tokenHash: string } | { userId: number }) {
    if (Buffer.byteLength(password,'utf8')>72) throw new BadRequestException('Mật khẩu không được vượt quá 72 byte.');
    try {
      return await this.db.withTransaction(async c => {
        const r = 'userId' in source
          ? await c.query<ApplicationRow>(`SELECT * FROM public.company_applications
              WHERE applicant_user_id=$1 AND status='APPROVED'
                AND activation_hash IS NOT NULL AND activation_expires_at>now() FOR UPDATE`,[source.userId])
          : await c.query<ApplicationRow>(`SELECT * FROM public.company_applications
              WHERE activation_hash=$1 AND status='APPROVED' AND activation_expires_at>now() FOR UPDATE`,[source.tokenHash]);
        const row=r.rows[0];
        if(!row) throw new BadRequestException('Hồ sơ chưa được chấp thuận hoặc đã hết hạn kích hoạt. Vui lòng yêu cầu quản trị viên cấp lại lời mời.');
        if('userId' in source && row.applicant_user_id !== source.userId)
          throw new BadRequestException('Hồ sơ không thuộc tài khoản hiện tại.');
        let accountId:number;
        if(row.applicant_user_id != null) {
          const account=await this.lockCustomer(c,row.applicant_user_id);
          if(account.email.toLowerCase()!==row.email || !await bcrypt.compare(password,account.password_hash))
            throw new BadRequestException('Thông tin xác thực không hợp lệ.');
          const active=await c.query(`SELECT 1 FROM public.bookings WHERE user_id=$1
            AND status IN ('PENDING','CONFIRMED') LIMIT 1`,[row.applicant_user_id]);
          if(active.rowCount) throw new ConflictException('Vui lòng hoàn tất hoặc hủy booking đang hoạt động trước khi kích hoạt.');
          const changed=await c.query(`UPDATE public.users SET role_id=(SELECT id FROM public.roles WHERE code='COMPANY_ADMIN')
            WHERE id=$1 RETURNING id`,[row.applicant_user_id]);
          if(!changed.rows[0]) throw new Error('COMPANY_ADMIN role missing.');
          accountId=changed.rows[0].id;
        } else {
          // Only pre-019 applications can use the original account creation flow.
          await this.assertUnusedEmail(c,row.email);
          const passwordHash=await bcrypt.hash(password,12);
          const u=await c.query(`INSERT INTO public.users(role_id,email,password_hash,full_name,phone)
            SELECT id,$1,$2,$3,$4 FROM public.roles WHERE code='COMPANY_ADMIN' RETURNING id`,[row.email,passwordHash,row.representative,row.phone]);
          if(!u.rows[0]) throw new Error('COMPANY_ADMIN role missing.');
          accountId=u.rows[0].id;
        }
        const slug=`partner-${row.id}-${randomBytes(8).toString('hex')}`;
        const company=await c.query(`INSERT INTO public.companies(account_user_id,name,slug,description,contact_email,contact_phone,status)
          VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE') RETURNING id`,[accountId,row.company_name,slug,row.description,row.email,row.phone]);
        await c.query(`UPDATE public.company_applications SET status='ACTIVATED',company_id=$2,
          activation_hash=NULL,activation_expires_at=NULL WHERE id=$1`,[row.id,company.rows[0].id]);
        await this.audit(c,row.id,accountId,'ACTIVATED',null);
        return {status:'ACTIVATED'};
      });
    } catch(e) {
      if(unique(e)) throw new ConflictException('Email hoặc doanh nghiệp đã tồn tại; liên hệ Platform Admin.');
      throw e;
    }
  }

  async contact(companyId:number,actor:number,dto:PartnerContactDto) {
    const subject=dto.subject.trim(), message=dto.message.trim();
    if(subject.length<2 || message.length<2 || /[\r\n]/.test(subject)) throw new BadRequestException('Nội dung liên hệ không hợp lệ.');
    return this.db.withTransaction(async c=>{
      const r=await c.query('SELECT c.name,u.email FROM public.companies c JOIN public.users u ON u.id=c.account_user_id WHERE c.id=$1',[companyId]);
      if(!r.rows[0]) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
      const inserted=await c.query(`INSERT INTO public.company_correspondences(company_id,sender_id,category,subject,message)
        VALUES ($1,$2,$3,$4,$5) RETURNING id`,[companyId,actor,dto.category,subject,message]);
      const id=inserted.rows[0].id;
      await this.email.enqueuePartnerMessage(c,{eventKey:`partner-contact:${id}`,eventType:'PARTNER_CONTACT',recipient:r.rows[0].email,
        companyName:r.rows[0].name,subject:`[STS] ${subject}`,message});
      return {id,emailQueued:true};
    });
  }

  async contacts(companyId:number) {
    return (await this.db.query('SELECT id,company_id,sender_id,category,subject,message,created_at FROM public.company_correspondences WHERE company_id=$1 ORDER BY id DESC LIMIT 100',[companyId])).rows;
  }

  async myContacts(userId:number) {
    return (await this.db.query(`SELECT m.id,m.category,m.subject,m.message,m.created_at FROM public.company_correspondences m
      JOIN public.companies c ON c.id=m.company_id WHERE c.account_user_id=$1 ORDER BY m.id DESC LIMIT 100`,[userId])).rows;
  }

  private async issueInvitation(c:PoolClient,row:ApplicationRow,actor:number,note:string,resend:boolean) {
    const token=randomBytes(32).toString('hex'), version=Number(row.invitation_version)+1;
    await c.query(`UPDATE public.company_applications SET status='APPROVED',reviewed_by=$2,reviewed_at=now(),review_note=$3,
      activation_hash=$4,activation_expires_at=now()+interval '48 hours',invitation_version=$5 WHERE id=$1`,
      [row.id,actor,note,digest(token),version]);
    await this.audit(c,row.id,actor,resend?'RESEND':'APPROVED',note);
    await this.email.enqueuePartnerMessage(c,{eventKey:`partner:${row.id}:approval:${version}`,eventType:'PARTNER_APPROVED',
      recipient:row.email,companyName:row.company_name,subject:'Hồ sơ đăng ký đối tác đã được chấp thuận',
      message:'Hồ sơ của Quý doanh nghiệp đã được chấp thuận. Vui lòng kích hoạt tài khoản trong 48 giờ để quản lý và kinh doanh tour trên STS. '+note,
      activationToken:token});
  }
  private async lockCustomer(c:PoolClient,userId:number) {
    const r=await c.query<{email:string;password_hash:string}>(`SELECT u.email,u.password_hash
      FROM public.users u JOIN public.roles r ON r.id=u.role_id
      WHERE u.id=$1 AND u.is_active AND r.code='CUSTOMER' FOR UPDATE OF u`,[userId]);
    if(!r.rows[0]) throw new ConflictException('Tài khoản không còn đủ điều kiện đăng ký đối tác.');
    return r.rows[0];
  }
  private async assertApplicant(c:PoolClient,row:ApplicationRow) {
    if(row.applicant_user_id == null) return this.assertUnusedEmail(c,row.email);
    const account=await this.lockCustomer(c,row.applicant_user_id);
    if(account.email.toLowerCase()!==row.email) throw new ConflictException('Email tài khoản đã thay đổi.');
  }
  private async assertUnusedEmail(c:PoolClient,email:string) {
    const r=await c.query('SELECT 1 FROM public.users WHERE lower(email)=lower($1)',[email]);
    if(r.rowCount) throw new ConflictException('Email đã được sử dụng; hãy đăng ký bằng email đại diện khác.');
  }
  private async lockApplication(c:PoolClient,id:number) {
    const r=await c.query<ApplicationRow>('SELECT * FROM public.company_applications WHERE id=$1 FOR UPDATE',[id]);
    if(!r.rows[0]) throw new NotFoundException('Không tìm thấy hồ sơ.');
    return r.rows[0];
  }
  private async audit(c:PoolClient,id:number,actor:number|null,action:string,note:string|null) {
    await c.query('INSERT INTO public.company_application_events(application_id,actor_id,action,note) VALUES ($1,$2,$3,$4)',[id,actor,action,note]);
  }
}
