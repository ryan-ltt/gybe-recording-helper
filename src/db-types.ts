// Generated from the live schema (supabase generate_typescript_types), trimmed
// to what the site reads and writes. Regenerate when the schema changes.
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type Table<Row, Insert = Partial<Row>> = { Row: Row; Insert: Insert; Update: Partial<Row>; Relationships: [] };

export type Database = {
    public: {
        Tables: {
            comments: Table<{ body: string; created_at: string | null; id: string; show_date: string; song: string; user_id: string },
                { body: string; show_date: string; song: string; user_id: string }>;
            pred_balances: Table<{ balance: number; updated_at: string; user_id: string }>;
            pred_bets: Table<{ created_at: string; id: number; market_id: number; outcome: string; prior_at_bet: number | null; stake: number; user_id: string }>;
            pred_markets: Table<{
                closes_at: string | null; created_at: string; id: number; kind: string; outcomes: Json; prior: Json;
                resolved_at: string | null; resolved_outcome: string | null; seed: number; show_date: string;
                slot: number | null; status: string; subject: string | null;
            }, {
                closes_at: string; kind: string; outcomes: Json; prior: Json; seed: number; show_date: string;
                slot: number | null; status: string; subject: string | null;
            }>;
            // email is write-only from the browser (migrations/005_hide_emails.sql), so it is not in Row
            profiles: {
                Row: { created_at: string | null; is_public: boolean; user_id: string; username: string };
                Insert: { user_id: string; username: string; email: string | null };
                Update: Partial<{ email: string | null; is_public: boolean; username: string }>;
                Relationships: [];
            };
            show_tracking: Table<{ attended: boolean; attended_notes: string | null; listened: boolean; listened_notes: string | null; show_date: string; user_id: string },
                { attended: boolean; attended_notes: string | null; listened: boolean; listened_notes: string | null; show_date: string; user_id: string }>;
            user_picks: Table<{ note: string | null; rank: number; show_date: string; user_id: string },
                { note: string | null; rank: number; show_date: string; user_id: string }>;
            user_roles: Table<{ granted_at: string; role: string; user_id: string }>;
            votes: Table<{ created_at: string | null; id: string; show_date: string; song: string; user_id: string },
                { show_date: string; song: string; user_id: string }>;
        };
        Views: {
            performance_scores: { Row: { show_date: string | null; song: string | null; votes: number | null }; Relationships: [] };
        };
        Functions: {
            ensure_balance: { Args: Record<PropertyKey, never>; Returns: number };
            place_bet: { Args: { p_market_id: number; p_outcome: string; p_price: number; p_stake: number }; Returns: Json };
            settle_payout: { Args: { p_amount: number; p_market: number; p_reason: string; p_user: string }; Returns: boolean };
        };
    };
};
